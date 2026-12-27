import type { AnimationClip, AnimationTrack, Easing } from './animation'
import { cloneValue } from './draft'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument, DesignNode, Stroke } from './model'
import type { MotionAudioAsset, MotionAudioTrack } from './motion-audio'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { utf8ByteLength } from './shared/encoding'
import { hasControlCharacters } from './shared/text'
import { resourceLimits } from './resource-budget'

export const MOTION_TRACKS_SCHEMA = 40
const MAX_PATH_TRIM_COMMANDS = 4096
const motionAudioAssetChars = Math.ceil(resourceLimits().maxMotionAudioBytes / 3) * 4
const MAX_MOTION_AUDIO_ASSET_CHARS = motionAudioAssetChars
const MAX_MOTION_AUDIO_CLIP_CHARS = motionAudioAssetChars * 3
const MAX_MOTION_AUDIO_DOC_CHARS = motionAudioAssetChars * 4
const NAMED_EASINGS = new Set([
  'ease-in-sine', 'ease-out-sine', 'ease-in-out-sine',
  'ease-in-quad', 'ease-out-quad', 'ease-in-out-quad',
  'ease-in-cubic', 'ease-out-cubic', 'ease-in-out-cubic',
  'ease-in-quart', 'ease-out-quart', 'ease-in-out-quart',
  'ease-in-quint', 'ease-out-quint', 'ease-in-out-quint',
  'ease-in-expo', 'ease-out-expo', 'ease-in-out-expo',
  'ease-in-circ', 'ease-out-circ', 'ease-in-out-circ',
])
const MOTION_AUDIO_FORMATS = new Set(['aac', 'mpa', 'mp3', 'wav'])

export type TrimKeyframe = { timeMs: number; value: number; easing: Easing }
export type PathTrimTrack = { nodeId: string; start?: TrimKeyframe[]; end?: TrimKeyframe[] }
export type TextMotionEffect = {
  property: 'opacity' | 'x' | 'y'
  unit: 'character' | 'word' | 'line' | 'paragraph'
  amount: number
  durationMs: number
  staggerMs: number
  reverse: boolean
  exit: boolean
  easing: Easing
}
export type TextMotionStyle = { name: string; effects: TextMotionEffect[] }
export type TextMotionTrack = { nodeId: string; effects: TextMotionEffect[] }
export type MotionTracks = {
  pathTrims?: PathTrimTrack[]
  textAnimations?: TextMotionTrack[]
  audioAssets?: Record<string, MotionAudioAsset>
  audio?: MotionAudioTrack[]
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++i)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

const hasInvalidMotionChars = (value: string) => hasControlCharacters(value) || hasLoneSurrogate(value)

function assertWritableMotionTarget(doc: DesignDocument, clip: AnimationClip, nodeId: string) {
  if (isProtectedPage(doc, clip.pageId)) {
    throw new Error('受保护页面上的图层不可编辑动效轨道')
  }
  const parents = allParents(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (protectedNodeReason(doc, nodeId, protectedScope) !== null) {
    throw new Error('受保护页面或只读库中的图层不可编辑动效轨道')
  }
  if (doc.nodes[nodeId]?.instanceOrigin) {
    throw new Error('组件实例内部生成的图层不可直接编辑动效轨道')
  }
  if (isEffectivelyLocked(doc, nodeId, parents)) {
    throw new Error('动画图层已锁定，请先解锁')
  }
}

export function validEasing(easing: unknown): easing is Easing {
  if (!isRecord(easing) || typeof easing.kind !== 'string') return false
  if (easing.kind === 'linear' || easing.kind === 'hold') return true
  if (easing.kind === 'named') return typeof easing.name === 'string' && NAMED_EASINGS.has(easing.name)
  if (easing.kind === 'cubic') {
    const { x1, y1, x2, y2 } = easing
    return typeof x1 === 'number' && Number.isFinite(x1) && x1 >= 0 && x1 <= 1 &&
      typeof x2 === 'number' && Number.isFinite(x2) && x2 >= 0 && x2 <= 1 &&
      typeof y1 === 'number' && Number.isFinite(y1) && Math.abs(y1) <= 10 &&
      typeof y2 === 'number' && Number.isFinite(y2) && Math.abs(y2) <= 10
  }
  if (easing.kind === 'spring') {
    const { mass, stiffness, damping, velocity = 0 } = easing
    return typeof mass === 'number' && Number.isFinite(mass) && mass >= 0.0001 && mass <= 1000 &&
      typeof stiffness === 'number' && Number.isFinite(stiffness) && stiffness >= 0.01 && stiffness <= 1e6 &&
      typeof damping === 'number' && Number.isFinite(damping) && damping >= 0 && damping <= 1e5 &&
      typeof velocity === 'number' && Number.isFinite(velocity) && Math.abs(velocity) <= 10000
  }
  return false
}

export function sampleEasingValue(easing: Easing | undefined, progress: number, durationMs: number): number {
  if (!Number.isFinite(progress) || progress <= 0) return 0
  if (progress >= 1) return 1
  if (!easing || easing.kind === 'linear') return progress
  if (easing.kind === 'hold') return 0
  if (easing.kind === 'named') {
    const t = progress
    switch (easing.name) {
      case 'ease-in-sine': return 1 - Math.cos((t * Math.PI) / 2)
      case 'ease-out-sine': return Math.sin((t * Math.PI) / 2)
      case 'ease-in-out-sine': return -(Math.cos(Math.PI * t) - 1) / 2
      case 'ease-in-quad': return t * t
      case 'ease-out-quad': return 1 - (1 - t) * (1 - t)
      case 'ease-in-out-quad': return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
      case 'ease-in-cubic': return t * t * t
      case 'ease-out-cubic': return 1 - Math.pow(1 - t, 3)
      case 'ease-in-out-cubic': return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
      case 'ease-in-quart': return Math.pow(t, 4)
      case 'ease-out-quart': return 1 - Math.pow(1 - t, 4)
      case 'ease-in-out-quart': return t < 0.5 ? 8 * Math.pow(t, 4) : 1 - Math.pow(-2 * t + 2, 4) / 2
      case 'ease-in-quint': return Math.pow(t, 5)
      case 'ease-out-quint': return 1 - Math.pow(1 - t, 5)
      case 'ease-in-out-quint': return t < 0.5 ? 16 * Math.pow(t, 5) : 1 - Math.pow(-2 * t + 2, 5) / 2
      case 'ease-in-expo': return Math.pow(2, 10 * t - 10)
      case 'ease-out-expo': return 1 - Math.pow(2, -10 * t)
      case 'ease-in-out-expo': return t < 0.5 ? Math.pow(2, 20 * t - 10) / 2 : (2 - Math.pow(2, -20 * t + 10)) / 2
      case 'ease-in-circ': return 1 - Math.sqrt(1 - t * t)
      case 'ease-out-circ': return Math.sqrt(1 - Math.pow(t - 1, 2))
      case 'ease-in-out-circ': return t < 0.5 ? (1 - Math.sqrt(1 - 4 * t * t)) / 2 : (Math.sqrt(1 - Math.pow(-2 * t + 2, 2)) + 1) / 2
      default: return progress
    }
  }
  if (easing.kind === 'cubic') {
    const curve = (a: number, b: number, t: number) => {
      const q = 1 - t
      return 3 * q * q * t * a + 3 * q * t * t * b + t * t * t
    }
    let lo = 0, hi = 1
    for (let i = 0; i < 48; i++) {
      const mid = (lo + hi) * 0.5
      if (curve(easing.x1, easing.x2, mid) < progress) lo = mid
      else hi = mid
    }
    return curve(easing.y1, easing.y2, (lo + hi) * 0.5)
  }
  if (easing.kind !== 'spring') return progress
  const mass = Number.isFinite(easing.mass) ? Math.max(0.0001, easing.mass) : 0.0001
  const stiffness = Number.isFinite(easing.stiffness) ? Math.max(0.01, easing.stiffness) : 0.01
  const damping = Number.isFinite(easing.damping) ? Math.max(0, easing.damping) : 0
  const v = Number.isFinite(easing.velocity) ? easing.velocity : 0
  const seconds = durationMs / 1000
  if (!(Number.isFinite(seconds) && seconds > 0)) return 1
  const omega = Math.sqrt(stiffness / mass)
  const zeta = damping / (2 * Math.sqrt(stiffness * mass))
  const curve = (t: number) => {
    let displacement: number
    if (Math.abs(zeta - 1) < 1e-7) {
      displacement = (-1 + (v - omega) * t) * Math.exp(-omega * t)
    } else if (zeta < 1) {
      const wd = omega * Math.sqrt(1 - zeta * zeta)
      displacement = Math.exp(-omega * zeta * t) * (-Math.cos(wd * t) + ((v - zeta * omega) / wd) * Math.sin(wd * t))
    } else {
      const q = Math.sqrt(zeta * zeta - 1)
      const r1 = -omega / (zeta + q)
      const r2 = -omega * (zeta + q)
      const a = (v + r2) / (r1 - r2)
      displacement = a * Math.exp(r1 * t) + (-1 - a) * Math.exp(r2 * t)
    }
    return 1 + displacement
  }
  const end = curve(seconds)
  return curve(progress * seconds) + progress * (1 - end)
}

export function samplePathTrim(track: PathTrimTrack | undefined, timeMs: number): [number, number] {
  const time = Number.isNaN(timeMs) ? 0 : timeMs
  const clamp01 = (value: number, fallback: number): number =>
    Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback
  const sampleAxis = (keys: readonly TrimKeyframe[] | undefined, fallback: number): number => {
    if (!keys?.length) return fallback
    if (time <= keys[0].timeMs) return clamp01(keys[0].value, fallback)
    const last = keys[keys.length - 1]
    if (time >= last.timeMs) return clamp01(last.value, fallback)
    let lo = 1
    let hi = keys.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (keys[mid].timeMs >= time) hi = mid
      else lo = mid + 1
    }
    const a = keys[lo - 1], b = keys[lo]
    const span = b.timeMs - a.timeMs
    const t = span > 0 ? sampleEasingValue(a.easing, (time - a.timeMs) / span, span) : 1
    return clamp01(a.value + (b.value - a.value) * t, fallback)
  }
  return [sampleAxis(track?.start, 0), sampleAxis(track?.end, 1)]
}

export function validateTextMotionEffects(effects: unknown): asserts effects is TextMotionEffect[] {
  if (!Array.isArray(effects) || !effects.length || effects.length > 8)
    throw new Error('A text animation needs one to eight basic effects')
  for (const effect of effects) {
    if (!isRecord(effect)) throw new Error('Invalid text animation effect')
    const property = effect.property
    const unit = effect.unit
    if (property !== 'opacity' && property !== 'x' && property !== 'y')
      throw new Error('Invalid text animation effect')
    if (unit !== 'character' && unit !== 'word' && unit !== 'line' && unit !== 'paragraph')
      throw new Error('Invalid text animation effect')
    const amount = effect.amount
    const durationMs = effect.durationMs
    const staggerMs = effect.staggerMs
    const minAmount = property === 'opacity' ? 0 : -4096
    const maxAmount = property === 'opacity' ? 1 : 4096
    if (
      typeof amount !== 'number' || !Number.isFinite(amount) || amount < minAmount || amount > maxAmount ||
      typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 1 || durationMs > 600000 ||
      typeof staggerMs !== 'number' || !Number.isFinite(staggerMs) || staggerMs < 0 || staggerMs > 600000 ||
      (effect.reverse !== undefined && typeof effect.reverse !== 'boolean') ||
      (effect.exit !== undefined && typeof effect.exit !== 'boolean') ||
      (effect.easing !== undefined && !validEasing(effect.easing))
    ) {
      throw new Error('Invalid text animation effect')
    }
  }
}

export function hasCenteredStroke(strokes: readonly Stroke[]): boolean {
  const visible = strokes.filter(stroke => stroke.visible && stroke.width > 0)
  return visible.length > 0 && visible.every(stroke => stroke.align === 'center')
}

function hasNonCenteredVisibleStroke(strokes: readonly Stroke[]): boolean {
  return strokes.some(stroke => stroke.visible && stroke.width > 0 && stroke.align !== 'center')
}

export function setTextAnimation(doc: DesignDocument, clip: AnimationClip, nodeId: string, effects: TextMotionEffect[]) {
  assertWritableMotionTarget(doc, clip, nodeId)
  if (doc.nodes[nodeId]?.kind !== 'text') throw new Error('Text animation requires a text layer')
  if (effects.length) validateTextMotionEffects(effects)
  const motion = clip.motion ??= {}
  const tracks = motion.textAnimations ??= []
  const index = tracks.findIndex(track => track.nodeId === nodeId)
  if (!effects.length) {
    if (index >= 0) tracks.splice(index, 1)
    if (!tracks.length) delete motion.textAnimations
    if (!motion.pathTrims?.length && !motion.textAnimations?.length && !motion.audio?.length) delete clip.motion
    return
  }
  const track = { nodeId, effects: cloneValue(effects) }
  if (index >= 0) tracks[index] = track
  else tracks.push(track)
  if (doc.schemaVersion < MOTION_TRACKS_SCHEMA) doc.schemaVersion = MOTION_TRACKS_SCHEMA
}

export function supportsPathTrim(node: DesignNode | undefined, track?: AnimationTrack) {
  if (!node || node.booleanOperation || node.vectorBrush || node.dynamicStroke || node.pathOffset) return false
  if (node.kind !== 'line' && (node.kind !== 'vector' || (!node.network?.edges.length && !node.vectorGeometry))) return false
  if (node.vectorGeometry) {
    const commands = node.vectorGeometry.stroke ?? node.vectorGeometry.fill
    if (commands.length < 2 || commands.length > MAX_PATH_TRIM_COMMANDS) return false
  }
  if (hasNonCenteredVisibleStroke(node.strokes)) return false
  if (track?.keyframes.some(key => hasNonCenteredVisibleStroke(key.value.strokes))) return false
  return hasCenteredStroke(node.strokes) || !!track?.keyframes.some(key => hasCenteredStroke(key.value.strokes))
}

export function hasInvalidMotionPathTrim(doc: DesignDocument): boolean {
  for (const clip of doc.animations ?? []) {
    for (const track of clip.motion?.pathTrims ?? []) {
      const keyTrack = clip.tracks.find(candidate => candidate.nodeId === track.nodeId)
      if (!supportsPathTrim(doc.nodes[track.nodeId], keyTrack)) return true
    }
  }
  return false
}

export function validateMotionTracks(doc: DesignDocument) {
  const styles = doc.designSystem?.motionTextStyles
  if (styles !== undefined) {
    if (!isRecord(styles)) throw new Error('Invalid text animation style catalog')
    const entries = Object.entries(styles)
    if (entries.length > 0 && (doc.schemaVersion < MOTION_TRACKS_SCHEMA || entries.length > 64))
      throw new Error('Text animation style budget or schema exceeded')
    for (const [id, style] of entries) {
      if (!id || utf8ByteLength(id) > 128 || hasInvalidMotionChars(id) || !isRecord(style) ||
        typeof style.name !== 'string' || !style.name.trim() || style.name.length > 200 ||
        hasInvalidMotionChars(style.name))
        throw new Error('Invalid text animation style identity')
      validateTextMotionEffects(style.effects)
    }
  }
  let audioDocChars = 0
  for (const clip of doc.animations ?? []) {
    if (clip.motion === undefined) continue
    if (!isRecord(clip.motion)) throw new Error('Invalid motion tracks')
    if (doc.schemaVersion < MOTION_TRACKS_SCHEMA)
      throw new Error('Motion tracks require schema 40')
    const pathTrims = clip.motion.pathTrims ?? []
    const textAnimations = clip.motion.textAnimations ?? []
    const audio = clip.motion.audio ?? []
    const audioAssets = clip.motion.audioAssets ?? {}
    if (!Array.isArray(pathTrims) || !Array.isArray(textAnimations) || !Array.isArray(audio) || !isRecord(audioAssets))
      throw new Error('Invalid motion tracks')
    if (pathTrims.length + textAnimations.length > 1024)
      throw new Error('Motion tracks require schema 40 and a bounded track count')
    const page = doc.pages.find(p => p.id === clip.pageId)
    const descendants = new Set<string>()
    if (page) {
      const pending = [...page.children]
      while (pending.length) {
        const id = pending.pop()!
        if (descendants.has(id)) continue
        descendants.add(id)
        pending.push(...(doc.nodes[id]?.children ?? []))
      }
    }
    const trimmed = new Set<string>()
    for (const track of pathTrims) {
      if (!isRecord(track) || typeof track.nodeId !== 'string' || !descendants.has(track.nodeId) || trimmed.has(track.nodeId))
        throw new Error('Invalid or duplicate path trim target')
      trimmed.add(track.nodeId)
      const keyTrack = clip.tracks.find(candidate => candidate.nodeId === track.nodeId)
      const start = track.start ?? []
      const end = track.end ?? []
      if (!Array.isArray(start) || !Array.isArray(end) || (!start.length && !end.length) ||
        !supportsPathTrim(doc.nodes[track.nodeId], keyTrack))
        throw new Error('Path trim requires a vector path with a centered stroke')
      for (const keys of [start, end]) {
        if (keys.length > 256) throw new Error('Path trim keyframe budget exceeded')
        let previous = -1
        for (const key of keys) {
          if (!isRecord(key) ||
            typeof key.timeMs !== 'number' || !Number.isFinite(key.timeMs) ||
            key.timeMs < 0 || key.timeMs <= previous || key.timeMs > clip.durationMs ||
            typeof key.value !== 'number' || !Number.isFinite(key.value) || key.value < 0 || key.value > 1 ||
            (key.easing !== undefined && !validEasing(key.easing)))
            throw new Error('Invalid path trim keyframe')
          previous = key.timeMs
        }
      }
    }
    const styled = new Set<string>()
    for (const track of textAnimations) {
      if (!isRecord(track) || typeof track.nodeId !== 'string' ||
        !descendants.has(track.nodeId) || doc.nodes[track.nodeId]?.kind !== 'text' || styled.has(track.nodeId))
        throw new Error('Invalid or duplicate text animation target')
      styled.add(track.nodeId)
      validateTextMotionEffects(track.effects)
    }
    const assetEntries = Object.entries(audioAssets)
    if (audio.length > 32 || assetEntries.length > 32)
      throw new Error('Motion audio track budget exceeded')
    let clipChars = 0
    for (const [id, asset] of assetEntries) {
      if (!id || utf8ByteLength(id) > 128 || hasInvalidMotionChars(id) || !isRecord(asset) ||
        typeof asset.format !== 'string' || !MOTION_AUDIO_FORMATS.has(asset.format) ||
        typeof asset.data !== 'string' || asset.data.length < 16 || asset.data.length > MAX_MOTION_AUDIO_ASSET_CHARS ||
        asset.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(asset.data) ||
        typeof asset.durationMs !== 'number' || !Number.isFinite(asset.durationMs) ||
        asset.durationMs < 1 || asset.durationMs > 600000)
        throw new Error('Invalid or over-budget embedded motion audio')
      clipChars += asset.data.length
      if (clipChars > MAX_MOTION_AUDIO_CLIP_CHARS)
        throw new Error('Invalid or over-budget embedded motion audio')
    }
    audioDocChars += clipChars
    if (audioDocChars > MAX_MOTION_AUDIO_DOC_CHARS)
      throw new Error('Document motion audio budget exceeded')
    const audioIds = new Set<string>()
    const referencedAssets = new Set<string>()
    for (const track of audio) {
      if (!isRecord(track) || typeof track.id !== 'string' || !track.id || track.id.length > 128 ||
        hasInvalidMotionChars(track.id) || audioIds.has(track.id) ||
        typeof track.assetId !== 'string' || !Object.hasOwn(audioAssets, track.assetId))
        throw new Error('Invalid motion audio track')
      audioIds.add(track.id)
      const asset = audioAssets[track.assetId]
      if (typeof track.name !== 'string' || !track.name.trim() || track.name.length > 255 ||
        hasInvalidMotionChars(track.name) ||
        typeof track.startMs !== 'number' || !Number.isFinite(track.startMs) || track.startMs < 0 ||
        typeof track.offsetMs !== 'number' || !Number.isFinite(track.offsetMs) || track.offsetMs < 0 ||
        typeof track.durationMs !== 'number' || !Number.isFinite(track.durationMs) ||
        track.durationMs < 1 || track.durationMs > 600000 ||
        track.startMs + track.durationMs > clip.durationMs + 1e-6 ||
        track.offsetMs + track.durationMs > asset.durationMs + 1e-6 ||
        typeof track.volume !== 'number' || !Number.isFinite(track.volume) || track.volume < 0 || track.volume > 1 ||
        (track.muted !== undefined && typeof track.muted !== 'boolean'))
        throw new Error('Invalid motion audio track')
      referencedAssets.add(track.assetId)
    }
    if (referencedAssets.size !== assetEntries.length)
      throw new Error('Motion audio catalog contains an unreferenced asset')
  }
}

export function supportsDrawOn(node: DesignNode | undefined) {
  if (!node || !supportsPathTrim(node)) return false
  if (node.kind === 'line') return true
  if (node.vectorGeometry) {
    const commands = node.vectorGeometry.stroke ?? node.vectorGeometry.fill
    return commands.length > 1 && !commands.includes('close') &&
      commands.filter(command => typeof command === 'object' && 'move' in command).length === 1
  }
  const network = node.network!
  const neighbors = new Map<string, string[]>()
  for (const edge of network.edges) {
    for (const [from, to] of [[edge.from, edge.to], [edge.to, edge.from]]) {
      const incident = neighbors.get(from) ?? []
      incident.push(to)
      neighbors.set(from, incident)
    }
  }
  const endpoints = [...neighbors].filter(([, incident]) => incident.length === 1)
  if (endpoints.length !== 2 || [...neighbors.values()].some(incident => incident.length > 2)) return false
  const seen = new Set<string>()
  let next: string | undefined = endpoints[0][0]
  while (next && !seen.has(next)) {
    seen.add(next)
    next = neighbors.get(next)?.find(id => !seen.has(id))
  }
  return seen.size === neighbors.size
}

function trimTrack(doc: DesignDocument, clip: AnimationClip, nodeId: string) {
  assertWritableMotionTarget(doc, clip, nodeId)
  const keyTrack = clip.tracks.find(candidate => candidate.nodeId === nodeId)
  if (!supportsPathTrim(doc.nodes[nodeId], keyTrack)) throw new Error('Path trim requires a vector path with a centered stroke')
  const motion = clip.motion ??= {}
  const tracks = motion.pathTrims ??= []
  let track = tracks.find(candidate => candidate.nodeId === nodeId)
  if (!track) {
    track = { nodeId }
    tracks.push(track)
  }
  if (doc.schemaVersion < MOTION_TRACKS_SCHEMA) doc.schemaVersion = MOTION_TRACKS_SCHEMA
  return track
}

export function recordPathTrim(doc: DesignDocument, clip: AnimationClip, nodeId: string,
  bound: 'start' | 'end', value: number, timeMs: number, easing: Easing) {
  if (!Number.isFinite(value) || value < 0 || value > 1 || !Number.isFinite(timeMs) || timeMs < 0 || timeMs > clip.durationMs || !validEasing(easing))
    throw new Error('Invalid path trim keyframe')
  const track = trimTrack(doc, clip, nodeId)
  const keys = track[bound] ??= []
  if (!keys.length && timeMs > 0) keys.push({ timeMs: 0, value: bound === 'start' ? 0 : 1, easing: cloneValue(easing) })
  const index = keys.findIndex(key => key.timeMs === timeMs)
  const key = { timeMs, value, easing: cloneValue(easing) }
  if (index < 0) keys.push(key)
  else keys[index] = key
  keys.sort((a, b) => a.timeMs - b.timeMs)
}

export function drawOnPath(doc: DesignDocument, clip: AnimationClip, nodeId: string, easing: Easing) {
  assertWritableMotionTarget(doc, clip, nodeId)
  if (!supportsDrawOn(doc.nodes[nodeId])) throw new Error('Draw on requires a single open path')
  const track = trimTrack(doc, clip, nodeId)
  delete track.start
  track.end = [
    { timeMs: 0, value: 0, easing: cloneValue(easing) },
    { timeMs: clip.durationMs, value: 1, easing: { kind: 'linear' } },
  ]
}
