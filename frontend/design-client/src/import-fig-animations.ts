import type { DesignDocument } from './model'
import { validEasing } from './motion-tracks'

const GUID_KEY = /^\d+:\d+$/

function validGuidKey(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 48 && GUID_KEY.test(value)
}

function remapPoseReferences(value: unknown, resolveNode: (key: unknown) => string | undefined): boolean {
  if (Array.isArray(value)) return value.every(item => remapPoseReferences(item, resolveNode))
  if (!value || typeof value !== 'object') return true
  const record = value as Record<string, unknown>
  for (const field of ['sourceNodeId']) {
    if (!Object.hasOwn(record, field)) continue
    const mapped = resolveNode(record[field])
    if (!mapped) return false
    record[field] = mapped
  }
  return Object.values(record).every(item => remapPoseReferences(item, resolveNode))
}

function validKeyframe(value: unknown, durationMs: number, previous: number): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const frame = value as Record<string, unknown>
  const time = frame.timeMs
  if (typeof time !== 'number' || !Number.isFinite(time) || time < 0 || time > durationMs || time <= previous) return false
  if (!frame.value || typeof frame.value !== 'object' || Array.isArray(frame.value)) return false
  const easing = frame.easing
  return validEasing(easing)
}

/** Restore Futureox animation clips retained in `meta.json` and remap their
 * node/page references from archive GUID keys to the imported document IDs.
 * Foreign, oversized, malformed or stale entries are ignored fail-closed. */
export function applyFigAnimationRetention(
  doc: DesignDocument,
  meta: Record<string, unknown> | undefined,
  ids: Map<string, string>,
) {
  if (!meta || meta.generator !== 'futureox-design') return
  const root = meta.futureox_animations
  if (!root || typeof root !== 'object' || Array.isArray(root)) return
  const retention = root as Record<string, unknown>
  if (retention.version !== 1 || !Array.isArray(retention.clips)) return
  const pages = new Set(doc.pages.map(page => page.id))
  const resolveNode = (key: unknown): string | undefined => {
    if (!validGuidKey(key)) return undefined
    const mapped = ids.get(key)
    return mapped && doc.nodes[mapped] ? mapped : undefined
  }
  const resolvePage = (key: unknown): string | undefined => {
    if (!validGuidKey(key)) return undefined
    const mapped = ids.get(key)
    return mapped && pages.has(mapped) ? mapped : undefined
  }
  const clips: NonNullable<DesignDocument['animations']> = []
  const clipIds = new Set<string>()
  let totalKeyframes = 0
  for (const raw of retention.clips.slice(0, 64)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const clip = structuredClone(raw) as Record<string, unknown>
    const id = clip.id
    if (typeof id !== 'string' || !id || id.length > 128 || clipIds.has(id)) continue
    if (typeof clip.name !== 'string' || clip.name.length > 200) continue
    const durationMs = clip.durationMs
    if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 1 || durationMs > 600000) continue
    const delay = clip.delayMs ?? 0
    if (typeof delay !== 'number' || !Number.isFinite(delay) || delay < 0 || delay > 600000) continue
    clip.delayMs = delay
    if (!['once', 'loop', 'alternate'].includes(String(clip.repeat ?? 'once'))) continue
    clip.repeat = String(clip.repeat ?? 'once')
    const pageId = resolvePage(clip.pageId)
    if (!pageId) continue
    clip.pageId = pageId
    if (!Array.isArray(clip.tracks) || clip.tracks.length > 1024) continue
    let valid = true
    let frames = 0
    for (const track of clip.tracks) {
      if (!track || typeof track !== 'object' || Array.isArray(track)) { valid = false; break }
      const entry = track as Record<string, unknown>
      const nodeId = resolveNode(entry.nodeId)
      if (!nodeId) { valid = false; break }
      entry.nodeId = nodeId
      if (!Array.isArray(entry.keyframes) || !entry.keyframes.length || entry.keyframes.length > 256) { valid = false; break }
      let previous = -1
      for (const frame of entry.keyframes) {
        if (!validKeyframe(frame, durationMs, previous)) { valid = false; break }
        previous = (frame as { timeMs: number }).timeMs
      }
      if (!valid) break
      const turns = entry.rotationTurns ?? 0
      if (typeof turns !== 'number' || !Number.isInteger(turns) || Math.abs(turns) > 16) { valid = false; break }
      entry.rotationTurns = turns
      frames += entry.keyframes.length
    }
    if (!valid || totalKeyframes + frames > 16384) continue
    if (clip.tracks.length === 0) {
      const motion = clip.motion as Record<string, unknown> | undefined
      const hasMotion = !!motion && (
        (Array.isArray(motion.pathTrims) && motion.pathTrims.length > 0) ||
        (Array.isArray(motion.textAnimations) && motion.textAnimations.length > 0) ||
        (Array.isArray(motion.audio) && motion.audio.length > 0)
      )
      if (!hasMotion) continue
    }
    if (clip.motion && typeof clip.motion === 'object' && !Array.isArray(clip.motion)) {
      const motion = clip.motion as Record<string, unknown>
      for (const field of ['pathTrims', 'textAnimations']) {
        if (!Array.isArray(motion[field])) continue
        for (const item of motion[field] as unknown[]) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) { valid = false; break }
          const target = item as Record<string, unknown>
          const mapped = resolveNode(target.nodeId)
          if (!mapped) { valid = false; break }
          target.nodeId = mapped
        }
        if (!valid) break
      }
    }
    if (!valid || !remapPoseReferences(clip, resolveNode)) continue
    totalKeyframes += frames
    clipIds.add(id)
    clips.push(clip as NonNullable<DesignDocument['animations']>[number])
  }
  if (clips.length) doc.animations = clips
}

/** Raise the imported document schema floor for retained animation features
 * that the generic FIG import path does not scan. */
export function ensureFigAnimationSchema(doc: DesignDocument) {
  if (!doc.animations?.length) return
  const bump = (version: number) => {
    if (doc.schemaVersion < version) doc.schemaVersion = version as DesignDocument['schemaVersion']
  }
  for (const clip of doc.animations) {
    if (clip.motion) bump(40)
    for (const track of clip.tracks) {
      for (const key of track.keyframes) {
        const pose = key.value
        if (!pose) continue
        if (pose.layoutGap !== undefined) bump(37)
        if (pose.spatial) bump(24)
        if (pose.vectorGeometry) bump(16)
        const paints = [...(pose.fills ?? []), ...(pose.strokes ?? []).map(stroke => stroke.paint)]
        if (paints.some(paint => paint.spreadMethod !== undefined)) bump(42)
        if (paints.some(paint => paint.colorInterpolation === 'oklch' || paint.colorInterpolation === 'oklab')) bump(38)
        for (const effect of pose.effects ?? []) {
          if (effect.glass || effect.texture) bump(5)
          if (effect.gradientBlur || effect.inactiveGradientBlur) bump(9)
          if (effect.kind === 'zoom-blur') bump(19)
          if (effect.kind === 'gaussian-blur' || effect.kind === 'motion-blur') bump(18)
          if (effect.kind === 'color-controls' || effect.colorControls) bump(17)
        }
      }
    }
  }
}
