import { changeMotion, motionReadOnly } from './motion-editing'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { HostFileInput } from './HostFileInput'
import { createPortal } from 'react-dom'
import type { AnimationClip } from './animation'
import { useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import type { Editor } from './engine'
import { useInterfacePreferences } from './interface-preference'
import { uid } from './model'
import { importMotionAudio, motionAudioErrorMessage, motionAudioFormats, type MotionAudioAsset, type MotionAudioTrack } from './motion-audio'
import { MOTION_TRACKS_SCHEMA } from './motion-tracks'

export function MotionAudioControls({ editor, clip, time }: { editor: Editor; clip: AnimationClip; time: number }) {
  const { locale } = useInterfacePreferences()
  const en = locale === 'en'
  const [selected, setSelected] = useState<string>()
  const [menu, setMenu] = useState<{ trackId: string; x: number; y: number }>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const fileInput = useRef<HTMLInputElement>(null)
  const dragging = useRef<string | undefined>(undefined)
  const activeImport = useRef(false)
  const volumeScrub = useRef<{ pointerId: number; session: number; editor: Editor; base: number } | null>(null)
  const volumeInput = useRef<HTMLInputElement>(null)
  const lastVolumeCommit = useRef<{ trackId: string; revision: number } | null>(null)
  const readOnly = useEditorReadOnly(editor)
  const panel = useEditorPanelSlice(editor, state => ({
    doc: state.doc,
    page: state.page,
    busy: state.busy,
  }))
  const interactionActive = useSyncExternalStore(editor.subscribe, () => editor.interactionActive)
  const externalInteraction = (interactionActive || editor.interactionActive) && !volumeScrub.current
  const locked = readOnly || motionReadOnly(editor, clip.pageId, panel.doc) || panel.busy || editor.state.busy || externalInteraction
  const tracks = clip.motion?.audio ?? []
  const active = tracks.find(track => track.id === selected)
  const canSplit = (track: MotionAudioTrack) => time >= track.startMs + 1 && time <= track.startMs + track.durationMs - 1
  const edit = (label: string, change: (target: AnimationClip) => void, amendLast = false) => {
    const result = changeMotion(editor, clip.pageId, label, draft => {
      const target = draft.animations?.find(item => item.id === clip.id)
      if (!target || target.pageId !== editor.state.page) throw Error('Motion clip changed')
      change(target)
      if (draft.schemaVersion < MOTION_TRACKS_SCHEMA) draft.schemaVersion = MOTION_TRACKS_SCHEMA
    }, amendLast)
    if (result.status === 'rejected') setError(en ? 'Audio edit could not be saved.' : '音频编辑无法保存。')
    else setError('')
    return result
  }
  const update = (track: MotionAudioTrack, values: Partial<MotionAudioTrack>, label: string, amendLast = false) => edit(label, clip => {
    const target = clip.motion?.audio?.find(item => item.id === track.id)
    if (!target) throw Error('Audio track changed')
    Object.assign(target, values)
  }, amendLast)
  const finishVolumeScrub = (cancel: boolean) => {
    const active = volumeScrub.current
    if (!active) return
    volumeScrub.current = null
    if (volumeInput.current?.hasPointerCapture?.(active.pointerId)) volumeInput.current.releasePointerCapture(active.pointerId)
    if (active.editor.sessionGeneration !== active.session || !active.editor.interactionActive) {
      if (cancel && volumeInput.current) volumeInput.current.value = String(active.base)
      return
    }
    if (cancel || motionReadOnly(active.editor, clip.pageId)) {
      active.editor.cancel()
      if (volumeInput.current) volumeInput.current.value = String(active.base)
    } else active.editor.commit()
  }
  const finishVolumeScrubRef = useRef(finishVolumeScrub)
  finishVolumeScrubRef.current = finishVolumeScrub
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || !volumeScrub.current) return
      event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation?.()
      finishVolumeScrubRef.current(true)
    }
    const onBlur = () => { if (volumeScrub.current) finishVolumeScrubRef.current(true) }
    const onPointerUp = (event: PointerEvent) => {
      if (volumeScrub.current?.pointerId === event.pointerId) finishVolumeScrubRef.current(false)
    }
    const onPointerCancel = (event: PointerEvent) => {
      if (volumeScrub.current?.pointerId === event.pointerId) finishVolumeScrubRef.current(true)
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', onBlur)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
    }
  }, [])
  useEffect(() => () => { if (volumeScrub.current) finishVolumeScrubRef.current(true) }, [editor, active?.id])
  const mute = (track: MotionAudioTrack) => update(track, { muted: !track.muted }, en ? 'Toggle audio mute' : '切换音频静音')
  const split = (track: MotionAudioTrack) => {
    if (!canSplit(track)) return
    const id = uid()
    const result = edit(en ? 'Split audio' : '切分音频', clip => {
      const audio = clip.motion?.audio
      const index = audio?.findIndex(item => item.id === track.id) ?? -1
      if (!audio || index < 0) throw Error('Audio track changed')
      const active = audio[index], elapsed = time - active.startMs
      audio.splice(index, 1, { ...active, durationMs: elapsed }, {
        ...active, id, startMs: time, offsetMs: active.offsetMs + elapsed, durationMs: active.durationMs - elapsed,
      })
    })
    if (result.status === 'committed') setSelected(id)
    setMenu(undefined)
  }
  const add = async (files: File[], position: number) => {
    if (motionReadOnly(editor, clip.pageId) || editor.state.busy || editor.interactionActive) return
    if (!files.length || activeImport.current) return
    if (files.length + tracks.length > 32) { setError(en ? 'Choose no more than 32 audio tracks.' : '最多可添加 32 条音频轨道。'); return }
    const stored = (target: AnimationClip) => Object.values(target.motion?.audioAssets ?? {})
      .reduce((total, asset) => total + asset.data.length, 0)
    const incomingChars = files.reduce((total, file) => total + Math.ceil(file.size / 3) * 4, 0)
    const documentChars = (editor.state.doc.animations ?? []).reduce((total, item) => total + stored(item), 0)
    if (stored(clip) + incomingChars > 24 * 1024 * 1024 || documentChars + incomingChars > 32 * 1024 * 1024) {
      setError(en ? 'Audio exceeds the document media budget.' : '音频超出了文档媒体容量。')
      return
    }
    activeImport.current = true
    setPending(true)
    const owner = editor.state.doc, session = editor.sessionGeneration
    try {
      const incoming: { id: string; assetId: string; asset: MotionAudioAsset; name: string }[] = []
      for (const file of files) {
        const asset = await importMotionAudio(file)
        const baseName = file.name.replace(/[\u0000-\u001f\u007f]/g, '').trim()
        const name = Array.from(baseName).slice(0, 60).join('') || (en ? 'Audio' : '音频')
        incoming.push({ id: uid(), assetId: uid(), asset, name })
      }
      if (
        editor.sessionGeneration !== session ||
        editor.state.doc !== owner ||
        editor.state.page !== clip.pageId ||
        motionReadOnly(editor, clip.pageId) ||
        editor.state.busy ||
        editor.interactionActive
      )
        throw Error('Document changed while opening audio')
      const startMs = Math.max(0, Math.min(clip.durationMs - 1, position))
      const result = edit(en ? 'Add motion audio' : '添加动画音频', clip => {
        const motion = clip.motion ??= {}
        const assets = motion.audioAssets ??= {}, audio = motion.audio ??= []
        for (const { id, assetId, asset, name } of incoming) {
          assets[assetId] = asset
          audio.push({ id, assetId, name, startMs, offsetMs: 0,
            durationMs: Math.min(asset.durationMs, clip.durationMs - startMs), volume: 1, muted: false })
        }
      })
      if (result.status === 'committed') setSelected(incoming[0].id)
    } catch (error) {
      const detail = motionAudioErrorMessage(error, en)
      setError(en ? `Audio could not be opened: ${detail}` : `无法打开音频：${detail}`)
    } finally { activeImport.current = false; setPending(false) }
  }
  return <fieldset disabled={locked} className="motion-extension motion-audio" data-testid="motion-audio" onKeyDown={event => {
    if (
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 ||
      locked ||
      motionReadOnly(editor, clip.pageId) ||
      editor.state.busy ||
      editor.interactionActive ||
      !event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.code !== 'KeyK' ||
      !active ||
      !canSplit(active)
    ) return
    event.preventDefault(); event.stopPropagation(); split(active)
  }}>
    <legend>{en ? 'Audio' : '音频'}</legend>
    <button type="button" disabled={locked || pending} data-testid="motion-audio-add" onClick={() => fileInput.current?.click()}>
      {pending ? (en ? 'Opening audio…' : '正在打开音频…') : (en ? 'Add audio' : '添加音频')}
    </button>
    <HostFileInput ref={fileInput} hidden multiple accept={motionAudioFormats.map(format => '.' + format).join(',')}
      onFiles={files => {
        void add(files, 0)
      }} />
    <div className="motion-audio-lanes" data-local-drop-zone="true" aria-label={en ? 'Audio timeline' : '音频时间轴'}
      onDragOver={event => {
        if (dragging.current || event.dataTransfer.types.includes('Files')) event.preventDefault()
      }}
      onDrop={event => {
        const track = tracks.find(item => item.id === dragging.current)
        const files = [...event.dataTransfer.files]
        if (!track && !files.length) return
        event.preventDefault(); event.stopPropagation()
        const box = event.currentTarget.getBoundingClientRect()
        const position = Math.round(clip.durationMs * Math.max(0, Math.min(1, (event.clientX - box.left) / Math.max(1, box.width))))
        dragging.current = undefined
        if (locked || motionReadOnly(editor, clip.pageId) || editor.state.busy || editor.interactionActive) return
        if (track) update(track, { startMs: Math.min(clip.durationMs - track.durationMs, position) }, en ? 'Move audio' : '移动音频')
        else void add(files, position)
      }}>
      {!tracks.length && <span>{en ? 'Drop an audio file here' : '将音频文件拖到这里'}</span>}
      {tracks.map(track => <div key={track.id} className="motion-audio-lane">
        <button type="button" draggable={!locked} data-motion-audio-track={track.id} aria-pressed={selected === track.id}
          onClick={() => { setSelected(track.id); setMenu(undefined) }}
          onContextMenu={event => {
            event.preventDefault()
            if (locked) return
            const rect = event.currentTarget.getBoundingClientRect()
            const hasPointer = event.clientX !== 0 || event.clientY !== 0
            setSelected(track.id)
            setMenu({
              trackId: track.id,
              x: hasPointer ? event.clientX : rect.left,
              y: hasPointer ? event.clientY : rect.top,
            })
          }}
          onDragStart={event => { dragging.current = track.id; event.dataTransfer.setData('text/plain', track.name) }}
          onDragEnd={() => { dragging.current = undefined }}
          style={{ marginInlineStart: `${track.startMs / clip.durationMs * 100}%`, width: `${track.durationMs / clip.durationMs * 100}%` }}>
          {track.name}
        </button>
      </div>)}
    </div>
    {active && <>
      <label>{en ? 'Volume' : '音量'} <input ref={volumeInput} type="range" name="motion-audio-volume" min={0} max={100}
        value={Math.round(active.volume * 100)}
        onPointerDown={event => {
          if (motionReadOnly(editor, clip.pageId) || event.button !== 0 || !event.isPrimary || editor.interactionActive || editor.state.busy) return
          lastVolumeCommit.current = null
          editor.begin(en ? 'Change audio volume' : '修改音量')
          if (!editor.interactionActive) return
          volumeScrub.current = { pointerId: event.pointerId, session: editor.sessionGeneration, editor, base: Math.round(active.volume * 100) }
          event.currentTarget.setPointerCapture?.(event.pointerId)
        }}
        onPointerUp={event => { if (volumeScrub.current?.pointerId === event.pointerId) finishVolumeScrub(false) }}
        onPointerCancel={event => { if (volumeScrub.current?.pointerId === event.pointerId) finishVolumeScrub(true) }}
        onLostPointerCapture={event => { if (volumeScrub.current?.pointerId === event.pointerId) finishVolumeScrub(true) }}
        onChange={event => {
          if (editor.interactionActive && volumeScrub.current?.session !== editor.sessionGeneration) return
          const label = en ? 'Change audio volume' : '修改音量'
          const amend = !volumeScrub.current &&
            lastVolumeCommit.current?.trackId === active.id &&
            lastVolumeCommit.current.revision === editor.state.version
          const result = update(active, { volume: event.target.valueAsNumber / 100 }, label, amend)
          if (result.status === 'committed') {
            lastVolumeCommit.current = { trackId: active.id, revision: result.revision }
          } else if (result.status !== 'preview') {
            lastVolumeCommit.current = null
          }
        }} /></label>
      <button type="button" disabled={locked} aria-pressed={active.muted} data-testid="motion-audio-mute" onClick={() => mute(active)}>
        {active.muted ? (en ? 'Unmute audio' : '取消静音') : (en ? 'Mute audio' : '静音')}
      </button>
      <button type="button" disabled={locked || !canSplit(active)} data-testid="motion-audio-split" onClick={() => split(active)}>
        {en ? 'Split at playhead' : '在播放头切分'}
      </button>
      <button type="button" disabled={locked} onClick={() => {
        if (locked || motionReadOnly(editor, clip.pageId) || editor.state.busy || editor.interactionActive) return
        edit(en ? 'Remove audio' : '移除音频', clip => {
          const motion = clip.motion!
          motion.audio = motion.audio!.filter(item => item.id !== active.id)
          if (!motion.audio.some(track => track.assetId === active.assetId)) delete motion.audioAssets?.[active.assetId]
        })
        setSelected(undefined); setMenu(undefined)
      }}>{en ? 'Remove audio' : '移除音频'}</button>
      {!locked && menu?.trackId === active.id && <MotionAudioMenu active={active} anchor={{ x: menu.x, y: menu.y }} en={en} canSplit={canSplit(active)}
        onMute={() => { mute(active); setMenu(undefined) }}
        onSplit={() => { split(active); setMenu(undefined) }}
        onClose={() => setMenu(undefined)} />}
    </>}
    {error && <p role="alert">{error}</p>}
  </fieldset>
}

export function clampMotionAudioMenuPosition(input: {
  anchorX: number
  anchorY: number
  menuWidth: number
  menuHeight: number
  viewportWidth: number
  viewportHeight: number
}) {
  const margin = 8
  const gap = 6
  const viewportWidth = Number.isFinite(input.viewportWidth) && input.viewportWidth > 0 ? input.viewportWidth : 1280
  const viewportHeight = Number.isFinite(input.viewportHeight) && input.viewportHeight > 0 ? input.viewportHeight : 800
  const menuWidth = Number.isFinite(input.menuWidth) && input.menuWidth > 0 ? input.menuWidth : 0
  const menuHeight = Number.isFinite(input.menuHeight) && input.menuHeight > 0 ? input.menuHeight : 0
  const anchorX = Number.isFinite(input.anchorX) ? input.anchorX : margin
  const anchorY = Number.isFinite(input.anchorY) ? input.anchorY : margin
  const maxLeft = Math.max(margin, viewportWidth - menuWidth - margin)
  const left = Math.max(margin, Math.min(anchorX, maxLeft))
  const fitsBelow = anchorY + gap + menuHeight <= viewportHeight - margin
  const preferredTop = fitsBelow
    ? anchorY + gap
    : anchorY - menuHeight - gap
  const maxTop = Math.max(margin, viewportHeight - menuHeight - margin)
  const top = Math.max(margin, Math.min(preferredTop, maxTop))
  return { left: Math.round(left), top: Math.round(top) }
}

function MotionAudioMenu({ active, anchor, en, canSplit, onMute, onSplit, onClose }: {
  active: { muted?: boolean }
  anchor: { x: number; y: number }
  en: boolean
  canSplit: boolean
  onMute: () => void
  onSplit: () => void
  onClose: () => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [coords, setCoords] = useState(() => clampMotionAudioMenuPosition({
    anchorX: anchor.x,
    anchorY: anchor.y,
    menuWidth: 220,
    menuHeight: 44,
    viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1280,
    viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 800,
  }))
  useLayoutEffect(() => {
    const place = () => {
      const rect = menuRef.current?.getBoundingClientRect()
      const next = clampMotionAudioMenuPosition({
        anchorX: anchor.x,
        anchorY: anchor.y,
        menuWidth: rect && rect.width > 0 ? rect.width : 220,
        menuHeight: rect && rect.height > 0 ? rect.height : 44,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      })
      setCoords(prev => (prev.left === next.left && prev.top === next.top ? prev : next))
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [anchor.x, anchor.y])
  useEffect(() => {
    menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (target && !menuRef.current?.contains(target)) onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    const onScroll = (event: Event) => {
      const target = event.target as Node | null
      if (target && menuRef.current?.contains(target)) return
      onClose()
    }
    const onBlur = () => onClose()
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [onClose])
  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={en ? 'Audio actions' : '音频操作'}
      className="motion-audio-menu"
      style={{ left: coords.left, top: coords.top }}
    >
      <button type="button" role="menuitem" onClick={onMute}>
        {active.muted ? (en ? 'Unmute audio' : '取消静音') : (en ? 'Mute audio' : '静音')}
      </button>
      <button type="button" role="menuitem" disabled={!canSplit} onClick={onSplit}>
        {en ? 'Split audio at playhead' : '在播放头切分音频'}
      </button>
    </div>,
    document.body,
  )
}
