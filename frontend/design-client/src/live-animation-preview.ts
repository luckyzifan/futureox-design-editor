import { useCallback, useSyncExternalStore } from 'react'
import type { AnimationSample } from './animation'
import { animationPreviewOwner, liveAnimationSampleForState, type AnimationPreviewOwner } from './animation-preview'
import type { Editor } from './engine'

/**
 * Out-of-band playback samples for "Play on canvas". The active canvas surface
 * subscribes directly, so a 60-120Hz rAF stream never enters root App state or
 * invalidates unrelated panels such as Layers and PageList.
 */
type Channel = {
  raw: { sample: AnimationSample; owner: AnimationPreviewOwner } | null
  valid: AnimationSample | null
  listeners: Set<() => void>
  stopEditor?: () => void
}
const channels = new WeakMap<Editor, Channel>()

function channel(editor: Editor): Channel {
  let state = channels.get(editor)
  if (!state) {
    state = { raw: null, valid: null, listeners: new Set() }
    channels.set(editor, state)
  }
  return state
}

function notify(state: Channel) {
  for (const listener of [...state.listeners]) listener()
}

function clear(state: Channel) {
  if (state.raw === null && state.valid === null) return
  state.raw = null
  state.stopEditor?.()
  state.stopEditor = undefined
  if (state.valid !== null) {
    state.valid = null
    notify(state)
  }
}

function refresh(editor: Editor, state: Channel) {
  const raw = state.raw
  if (!raw) return
  const current = editor.state
  const valid = liveAnimationSampleForState(
    current.doc, current.page, editor.sessionGeneration, current.version, raw.sample, raw.owner,
  )
  if (valid === state.valid) return
  state.valid = valid
  if (!valid) {
    state.raw = null
    state.stopEditor?.()
    state.stopEditor = undefined
  }
  notify(state)
}

export function publishLiveAnimationSample(editor: Editor, sample: AnimationSample | null) {
  const state = channel(editor)
  if (!sample) {
    clear(state)
    return
  }
  const current = editor.state
  const owner = animationPreviewOwner(current.doc, current.page, editor.sessionGeneration, current.version, sample.clipId)
  const valid = liveAnimationSampleForState(
    current.doc, current.page, editor.sessionGeneration, current.version, sample, owner,
  )
  if (!valid) {
    clear(state)
    return
  }
  state.raw = { sample: valid, owner }
  if (!state.stopEditor) state.stopEditor = editor.subscribe(() => refresh(editor, state))
  if (state.valid !== valid) {
    state.valid = valid
    notify(state)
  }
}

export function isLiveAnimationActive(editor: Editor): boolean {
  return !!channels.get(editor)?.valid
}

export function subscribeLiveAnimation(editor: Editor, listener: () => void): () => void {
  const state = channel(editor)
  state.listeners.add(listener)
  return () => { state.listeners.delete(listener) }
}

export function useLiveAnimationSample(source?: Editor): AnimationSample | null {
  const subscribe = useCallback((listener: () => void) => source
    ? subscribeLiveAnimation(source, listener)
    : () => {}, [source])
  const getSnapshot = useCallback(() => source ? channels.get(source)?.valid ?? null : null, [source])
  return useSyncExternalStore(subscribe, getSnapshot, () => null)
}

/** Clip identity only, so surface containers switch in/out of playback without
 * re-rendering on each animation frame. */
export function useLiveAnimationClipId(source?: Editor): string | undefined {
  const subscribe = useCallback((listener: () => void) => source
    ? subscribeLiveAnimation(source, listener)
    : () => {}, [source])
  const getSnapshot = useCallback(() => source ? channels.get(source)?.valid?.clipId : undefined, [source])
  return useSyncExternalStore(subscribe, getSnapshot, () => undefined)
}
