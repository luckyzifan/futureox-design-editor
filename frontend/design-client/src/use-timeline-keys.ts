import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react'
import type { Editor } from './engine'
import { clampKeyframeTime, type AnimationClip } from './animation'
import { isPlainKey } from './modal-keyboard'
import { useTimelinePan } from './use-timeline-pan'
import { trackKeys, editTimelineKeys, keyframeDragLimits, keyId, type SelectedKeyframe } from './timeline-keys'

type Key = SelectedKeyframe
type Drag = {
  target: HTMLButtonElement
  pointerId: number
  key: Key
  keys: Key[]
  clip: AnimationClip
  lane: DOMRect
  origin: number
  delta: number
  limits: ReturnType<typeof keyframeDragLimits>
}
type Marquee = {
  target: HTMLDivElement
  pointerId: number
  x: number
  y: number
  previous: Key[]
  additive: boolean
  moved: boolean
}
type Options = {
  editor: Editor
  clip: AnimationClip
  design: boolean
  selected: Key | null
  onSelect: (key: Key | null) => void
  onTime: (ms: number) => void
  onScrub?: (ms: number) => void
  timeAt: (offset: number, width: number) => number
  playhead: number
  locked: (nodeId: string) => boolean
}

export function useTimelineKeys({ editor, clip, design, selected, onSelect, onTime, onScrub, timeAt, playhead, locked }: Options) {
  const [batch, setBatch] = useState<{ clip: AnimationClip; keys: Key[] } | null>(null)
  const [drag, setDragState] = useState<Drag | null>(null)
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null)
  const active = useRef<Drag | null>(null)
  const marquee = useRef<Marquee | null>(null)
  const moved = useRef(false)
  const suppressClick = useRef(false)
  const selection = design && batch?.clip === clip && selected && batch.keys.at(-1) === selected
    ? batch.keys : selected ? [selected] : []
  const pan = useTimelinePan()
  const selectedIds = new Set(selection.map(keyId))
  const movingIds = useMemo(() => new Set(drag?.keys.map(keyId)), [drag])
  const byId = (key: Key) => selectedIds.has(keyId(key))
  const groupFor = (key: Key) => byId(key) ? selection : [key]
  const select = (keys: Key[]) => {
    const owner = editor.state.doc.animations?.find(c => c.id === clip.id)
    setBatch(keys.length > 1 && owner ? { clip: owner, keys } : null)
    onSelect(keys.at(-1) ?? null)
  }
  const setDrag = (next: Drag | null) => {
    active.current = next
    setDragState(next)
  }
  function cancel() {
    const gesture = active.current ?? marquee.current
    if (!gesture) return
    active.current = null
    marquee.current = null
    moved.current = false
    suppressClick.current = true
    setDragState(null)
    setBox(null)
    if (gesture.target.hasPointerCapture?.(gesture.pointerId)) gesture.target.releasePointerCapture(gesture.pointerId)
  }
  useEffect(() => {
    cancel()
  }, [clip])

  function remove(key: Key) {
    if (editTimelineKeys(editor, clip, groupFor(key), 'delete')) select([])
  }
  function keyDown(event: KeyboardEvent, key: Key) {
    if (!isPlainKey(event)) return
    if (event.key !== 'Delete' && event.key !== 'Backspace') return
    event.preventDefault()
    event.stopPropagation?.()
    if (!active.current && !marquee.current && !locked(key.nodeId)) {
      if (design) (event.target as Element).closest<HTMLElement>('.animation-timeline-scroll')?.focus({ preventScroll: true })
      remove(key)
    }
  }

  function handlers(key: Key, laneKeys: readonly { timeMs: number }[], index: number) {
    const matches = (event: PointerEvent, current = active.current) =>
      current && (event.pointerId === undefined || current.pointerId === event.pointerId) && keyId(current.key) === keyId(key)
    return {
      'data-timeline-key': keyId(key),
      onClick(event: MouseEvent<HTMLButtonElement>) {
        if (moved.current || suppressClick.current) {
          moved.current = suppressClick.current = false
          return
        }
        if (design && (event?.shiftKey || event?.ctrlKey || event?.metaKey)) {
          select(byId(key) ? selection.filter(k => keyId(k) !== keyId(key)) : [...selection, key])
        } else {
          select([key])
          if (!design) onTime(key.timeMs)
        }
      },
      onDoubleClick(event: MouseEvent<HTMLButtonElement>) {
        if (!design) return
        event.stopPropagation()
        select([key])
        onTime(key.timeMs)
        onScrub?.(key.timeMs)
      },
      onKeyDown: (event: KeyboardEvent) => {
        if (!design || selected) keyDown(event, design && selected ? selected : key)
      },
      onPointerDown(event: PointerEvent<HTMLButtonElement>) {
        if (event.button !== undefined && event.button !== 0 || event.isPrimary === false) return
        moved.current = suppressClick.current = false
        const keys = groupFor(key)
        if (keys.some(k => locked(k.nodeId))) return
        const lane = event.currentTarget.closest('.animation-track-lane')?.getBoundingClientRect()
        if (!lane?.width) return
        event.currentTarget.setPointerCapture?.(event.pointerId)
        setDrag({ key, keys, clip, target: event.currentTarget, pointerId: event.pointerId, lane,
          origin: event.clientX, delta: 0, limits: keyframeDragLimits(clip, keys) })
      },
      onPointerMove(event: PointerEvent<HTMLButtonElement>) {
        const current = active.current
        if (!current || !matches(event, current) || current.clip !== clip) return
        if (design && !moved.current && Math.abs(event.clientX - current.origin) < 3) return
        const { lane, limits } = current
        const offset = design ? event.clientX - current.origin + key.timeMs / clip.durationMs * lane.width
          : event.clientX - lane.left
        let ms = timeAt(offset, lane.width)
        if (design && event.shiftKey) {
          const raw = offset / lane.width * clip.durationMs
          let distance = 7 * clip.durationMs / lane.width
          const snap = (time: number) => {
            if (Math.abs(raw - time) < distance) {
              distance = Math.abs(raw - time)
              ms = time
            }
          }
          snap(playhead)
          limits.stationary.forEach(snap)
        }
        if (current.keys.length === 1) ms = clampKeyframeTime(laneKeys, index, ms, clip.durationMs)
        const delta = Math.max(limits.min, Math.min(limits.max, ms - key.timeMs))
        if (delta !== current.delta) {
          moved.current = true
          setDrag({ ...current, delta })
        }
      },
      onPointerUp(event: PointerEvent<HTMLButtonElement>) {
        const current = active.current
        if (!current || !matches(event, current)) return
        setDrag(null)
        current.target.releasePointerCapture?.(current.pointerId)
        if (!current.delta || current.clip !== clip) return
        if (editTimelineKeys(editor, clip, current.keys, { move: current.delta })) {
          const next = current.keys.map(k => ({ ...k, timeMs: k.timeMs + current.delta }))
          if (design) current.target.closest<HTMLElement>('.animation-timeline-scroll')?.focus({ preventScroll: true })
          select(next)
          onTime(key.timeMs + current.delta)
        }
      },
      onPointerCancel: (event: PointerEvent) => { if (matches(event)) cancel() },
      onLostPointerCapture: (event: PointerEvent) => { if (matches(event)) cancel() },
    }
  }

  function marqueeKeys(rect: NonNullable<typeof box>, gesture: Marquee) {
    const authored = new Map(clip.tracks.flatMap(track => trackKeys(track)).map(key => [keyId(key), key]))
    const keys = new Map<string, Key>()
    if (gesture.additive) for (const key of gesture.previous) keys.set(keyId(key), key)
    for (const marker of gesture.target.querySelectorAll<HTMLElement>('[data-timeline-key]')) {
      const bounds = marker.getBoundingClientRect()
      const x = bounds.left + bounds.width / 2, y = bounds.top + bounds.height / 2
      if (x < rect.left || x > rect.left + rect.width || y < rect.top || y > rect.top + rect.height) continue
      const id = marker.dataset.timelineKey
      const key = id && authored.get(id)
      if (id && key) keys.set(id, key)
    }
    return [...keys.values()]
  }

  function dragBox(event: PointerEvent, current: Marquee) {
    return {
      left: Math.min(current.x, event.clientX), top: Math.min(current.y, event.clientY),
      width: Math.abs(event.clientX - current.x), height: Math.abs(event.clientY - current.y),
    }
  }

  const area = design ? {
    ...pan,
    tabIndex: 0,
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      const target = event.target as HTMLElement
      if (event.button || !event.isPrimary || !target.closest('.animation-track-lane') ||
          target.closest('button,.animation-ruler')) return
      marquee.current = { target: event.currentTarget, pointerId: event.pointerId, moved: false,
        x: event.clientX, y: event.clientY, previous: selection, additive: event.shiftKey || event.ctrlKey || event.metaKey }
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const current = marquee.current
      if (!current || current.pointerId !== event.pointerId) return
      if (!event.buttons) return cancel()
      const rect = dragBox(event, current)
      if (!current.moved) {
        if (Math.max(rect.width, rect.height) < 4) return
        current.moved = true
        current.target.setPointerCapture?.(event.pointerId)
      }
      setBox(rect)
    },
    onPointerUp(event: PointerEvent<HTMLDivElement>) {
      const current = marquee.current
      if (!current || current.pointerId !== event.pointerId) return
      marquee.current = null
      if (current.target.hasPointerCapture?.(current.pointerId)) current.target.releasePointerCapture(current.pointerId)
      if (current.moved) {
        select(marqueeKeys(dragBox(event, current), current))
        current.target.focus({ preventScroll: true })
      } else if (!current.additive) select([])
      setBox(null)
    },
    onPointerCancel() { if (marquee.current) cancel() },
    onLostPointerCapture() { if (marquee.current) cancel() },
    onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
      if (!isPlainKey(event)) return
      if (event.key === 'Escape' && selection.length) {
        event.preventDefault()
        event.stopPropagation()
        select([])
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selected && (event.target === event.currentTarget || (event.target as Element).closest('.animation-track-name'))) {
          keyDown(event, selected)
        } else {
          event.preventDefault()
          event.stopPropagation()
        }
      }
    },
  } : {}

  return {
    area, box, handlers, select, groupFor, remove, byId, cancel,
    active: !!drag || !!box,
    liveTime: (key: Key) => key.timeMs + (drag && movingIds.has(keyId(key)) ? drag.delta : 0),
  }
}
