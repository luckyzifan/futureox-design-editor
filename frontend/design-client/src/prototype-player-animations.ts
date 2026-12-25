import { useEffect, useMemo, useRef, useState } from 'react'
import {
  applySampledPoseToNode,
  PlaybackClock,
  sampleTrackPose,
  type AnimationClip,
  type AnimationSample,
} from './animation'
import type { DesignDocument } from './model'
import type { PrototypeState } from './prototype'
import { sampleAnimationClipTimeMs } from './prototype-player-helpers'
import { usePrototypeTimelineAudio } from './prototype-audio-bridge'

type AnimationEntry = NonNullable<PrototypeState['animationRuntime']>[string]

/** Compose non-primary concurrent timeline clips onto the rendered document so
 * multiple `play-animation` clips on the same page animate simultaneously while
 * the highest-serial clip keeps native WASM rendering (pathTrims/text/blur). */
export function applyConcurrentAnimations(
  doc: DesignDocument,
  pageId: string,
  samples: readonly AnimationSample[],
  primaryClipId?: string,
): DesignDocument {
  if (samples.length <= 1 || !doc.animations?.length) return doc
  const clipsById = new Map(doc.animations.map(clip => [clip.id, clip]))
  let nextNodes: DesignDocument['nodes'] | undefined
  for (const sample of samples) {
    if (sample.clipId === primaryClipId) continue
    const clip = clipsById.get(sample.clipId)
    if (!clip || clip.pageId !== pageId) continue
    const localTimeMs = Math.max(0, sample.timeMs - clip.delayMs)
    for (const track of clip.tracks) {
      const currentNode = (nextNodes ?? doc.nodes)[track.nodeId]
      if (!currentNode || !track.keyframes.length) continue
      const sampled = sampleTrackPose(track, localTimeMs)
      if (!nextNodes) nextNodes = { ...doc.nodes }
      nextNodes[track.nodeId] = applySampledPoseToNode(currentNode, sampled)
    }
  }
  return nextNodes ? { ...doc, nodes: nextNodes } : doc
}

export function usePrototypeAnimations(
  doc: DesignDocument,
  pageId: string,
  animationRuntime: PrototypeState['animationRuntime'],
) {
  const activeAnimations = useMemo(() => {
    if (!animationRuntime || !doc.animations?.length) return [] as Array<{ entry: AnimationEntry; clip: AnimationClip }>
    const clipsById = new Map(doc.animations.map(clip => [clip.id, clip]))
    const list: Array<{ entry: AnimationEntry; clip: AnimationClip }> = []
    for (const entry of Object.values(animationRuntime)) {
      if (entry.status === 'stopped') continue
      const clip = clipsById.get(entry.clipId)
      if (!clip || clip.pageId !== pageId) continue
      list.push({ entry, clip })
    }
    list.sort((a, b) => a.entry.serial - b.entry.serial)
    return list
  }, [animationRuntime, doc.animations, pageId])

  const activeAnimationEntry = activeAnimations.at(-1)?.entry
  const clocksRef = useRef<Map<string, { clock: PlaybackClock; serial: number; status: 'playing' | 'paused' }>>(new Map())
  const activeRef = useRef(activeAnimations)
  activeRef.current = activeAnimations

  const readAnimationInput = (): { animationTimeMs: Record<string, number> } | undefined => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const animationTimeMs: Record<string, number> = {}
    let count = 0
    for (const { entry, clip } of activeRef.current) {
      if (entry.status !== 'playing') continue
      const record = clocksRef.current.get(clip.id)
      if (!record) continue
      animationTimeMs[clip.id] = sampleAnimationClipTimeMs(clip, record.clock.value(now))
      count++
    }
    return count > 0 ? { animationTimeMs } : undefined
  }

  const [animationSamples, setAnimationSamples] = useState<AnimationSample[]>([])
  const signature = activeAnimations
    .map(({ entry }) => `${entry.clipId}:${entry.status}:${entry.serial}:${entry.timeMs}`)
    .join('|')

  useEffect(() => {
    const clocks = clocksRef.current
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const currentIds = new Set(activeAnimations.map(({ clip }) => clip.id))
    for (const clipId of [...clocks.keys()]) {
      if (!currentIds.has(clipId)) {
        clocks.get(clipId)?.clock.pause(now)
        clocks.delete(clipId)
      }
    }
    if (!activeAnimations.length) {
      setAnimationSamples([])
      return
    }
    const initial: AnimationSample[] = []
    let anyPlaying = false
    for (const { entry, clip } of activeAnimations) {
      let record = clocks.get(clip.id)
      if (!record) {
        record = { clock: new PlaybackClock(), serial: -1, status: 'paused' }
        clocks.set(clip.id, record)
      }
      if (record.serial !== entry.serial || record.status !== entry.status) {
        record.clock.seek(entry.timeMs, now)
        if (entry.status === 'playing') record.clock.play(now)
        else record.clock.pause(now)
        record.serial = entry.serial
        record.status = entry.status === 'playing' ? 'playing' : 'paused'
      }
      const sampledTime = entry.status === 'paused'
        ? entry.timeMs
        : sampleAnimationClipTimeMs(clip, record.clock.value(now))
      initial.push({ clipId: clip.id, timeMs: sampledTime })
      if (entry.status === 'playing') anyPlaying = true
    }
    setAnimationSamples(initial)
    if (!anyPlaying) return
    let raf = 0
    const rafFn = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : window.requestAnimationFrame?.bind(window)
    const cancelRafFn = typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : window.cancelAnimationFrame?.bind(window)
    if (!rafFn) return
    const tickAnim = (ts: number) => {
      const next: AnimationSample[] = []
      let keepRunning = false
      for (const { entry, clip } of activeAnimations) {
        const record = clocks.get(clip.id)
        if (!record || entry.status !== 'playing') {
          next.push({ clipId: clip.id, timeMs: entry.timeMs })
          continue
        }
        const t = record.clock.value(ts)
        next.push({ clipId: clip.id, timeMs: sampleAnimationClipTimeMs(clip, t) })
        const total = clip.delayMs + clip.durationMs
        if (clip.repeat === 'once' && t >= total) record.clock.pause(ts)
        else keepRunning = true
      }
      setAnimationSamples(next)
      if (keepRunning) raf = rafFn(tickAnim)
    }
    raf = rafFn(tickAnim)
    return () => cancelRafFn?.(raf)
  }, [signature, doc.animations, pageId])

  const audioClips = useMemo(() => activeAnimations.map(({ entry, clip }) => {
    const sample = animationSamples.find(item => item.clipId === clip.id)
    return {
      clip,
      playing: entry.status === 'playing',
      timeMs: sample?.timeMs ?? entry.timeMs,
      serial: entry.serial,
      clock: clocksRef.current.get(clip.id)?.clock,
    }
  }), [activeAnimations, animationSamples])
  const activeAudioClipsAttr = usePrototypeTimelineAudio(audioClips)

  const primaryAnimationSample = animationSamples.length ? animationSamples[animationSamples.length - 1] : null
  const activeAnimationClipsAttr = activeAnimations.length
    ? activeAnimations.map(({ entry }) => `${entry.clipId}:${entry.status}`).join(',')
    : undefined

  return {
    activeAnimationEntry,
    activeAnimationClipsAttr,
    activeAudioClipsAttr,
    animationSamples,
    primaryAnimationSample,
    readAnimationInput,
  }
}
