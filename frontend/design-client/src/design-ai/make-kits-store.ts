/** Local-only Make Kit store. Uses the desktop host atomic JSON store when
 * available and transparently falls back to bounded localStorage offline. */
import { desktopBridge, type DesktopBridge } from '../desktop'
import { AI_STORE_CHANGED } from './local-ai-store'
import {
  MAKE_KIT_LIMITS,
  normalizeMakeKit,
  type MakeKit,
} from './make-kits'

export const MAKE_KITS_CHANGED = 'futureox-design-make-kits-changed'
const MAKE_KITS_KEY = 'futureox.design-make-kits.v1'

function notifyChange() {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(MAKE_KITS_CHANGED))
  window.dispatchEvent(new Event(AI_STORE_CHANGED))
}

function hostError(res: unknown, fallback: string): Error {
  const message = res && typeof res === 'object' && typeof (res as { message?: unknown }).message === 'string'
    ? (res as { message: string }).message
    : ''
  return Object.assign(new Error(message || fallback), { code: 'MAKE_KITS_HOST_ERROR' })
}

function readLocalKits(): MakeKit[] {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage?.getItem(MAKE_KITS_KEY) : null
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const kits: MakeKit[] = []
    for (const entry of parsed.slice(0, MAKE_KIT_LIMITS.maxKits)) {
      const kit = normalizeMakeKit(entry)
      if (kit) kits.push(kit)
    }
    return kits
  } catch {
    return []
  }
}

function writeLocalKits(kits: readonly MakeKit[]): void {
  const bounded = kits.slice(0, MAKE_KIT_LIMITS.maxKits)
  const json = JSON.stringify(bounded)
  if (new TextEncoder().encode(json).byteLength > MAKE_KIT_LIMITS.maxKitFileBytes) {
    throw Object.assign(new Error('本地 Make Kits 存储超过大小上限。'), { code: 'MAKE_KITS_LIMIT' })
  }
  if (typeof window !== 'undefined') window.localStorage?.setItem(MAKE_KITS_KEY, json)
}

export async function listMakeKits(desktop?: DesktopBridge | null): Promise<MakeKit[]> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.makeKits) {
    const res = await bridge.makeKits.list()
    if (res.status === 'ok') {
      const kits: MakeKit[] = []
      for (const entry of (res.kits ?? []).slice(0, MAKE_KIT_LIMITS.maxKits)) {
        const kit = normalizeMakeKit(entry)
        if (kit) kits.push(kit)
      }
      return kits
    }
    throw hostError(res, '无法读取本地 Make Kits。')
  }
  return readLocalKits()
}

export async function saveMakeKit(
  kit: MakeKit,
  desktop?: DesktopBridge | null,
): Promise<{ ok: true; kit: MakeKit } | { ok: false; error: string }> {
  const normalized = normalizeMakeKit(kit)
  if (!normalized) return { ok: false, error: 'Make Kit 字段无效或超过本地上限。' }
  const bridge = desktop ?? desktopBridge()
  if (bridge?.makeKits) {
    const res = await bridge.makeKits.save({ kit: normalized })
    if (res.status === 'ok' && res.kit) {
      const saved = normalizeMakeKit(res.kit)
      if (!saved) return { ok: false, error: '本机返回了无效的 Make Kit。' }
      notifyChange()
      return { ok: true, kit: saved }
    }
    return { ok: false, error: res.status === 'error' ? res.message : 'Make Kit 保存已取消。' }
  }
  try {
    const existing = readLocalKits()
    const next = [normalized, ...existing.filter(item => item.id !== normalized.id)].slice(0, MAKE_KIT_LIMITS.maxKits)
    if (!existing.some(item => item.id === normalized.id) && existing.length >= MAKE_KIT_LIMITS.maxKits) {
      return { ok: false, error: `最多保存 ${MAKE_KIT_LIMITS.maxKits} 个本地 Make Kit。` }
    }
    writeLocalKits(next)
    notifyChange()
    return { ok: true, kit: normalized }
  } catch (error) {
    const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
    if (code === 'MAKE_KITS_LIMIT') {
      return { ok: false, error: '本地 Make Kits 存储超过大小上限。' }
    }
    if (error instanceof DOMException && error.name === 'QuotaExceededError') {
      return { ok: false, error: '本地存储空间已满，Make Kit 保存失败。' }
    }
    return { ok: false, error: 'Make Kit 保存失败。' }
  }
}

export async function removeMakeKit(id: string, desktop?: DesktopBridge | null): Promise<void> {
  const bridge = desktop ?? desktopBridge()
  if (bridge?.makeKits) {
    const res = await bridge.makeKits.remove({ id })
    if (res.status !== 'ok') throw hostError(res, 'Make Kit 删除失败。')
    notifyChange()
    return
  }
  writeLocalKits(readLocalKits().filter(item => item.id !== id))
  notifyChange()
}

export async function setMakeKitEnabled(id: string, enabled: boolean, desktop?: DesktopBridge | null): Promise<void> {
  const kits = await listMakeKits(desktop)
  const target = kits.find(item => item.id === id)
  if (!target) return
  const result = await saveMakeKit({ ...target, enabled, updatedAt: Date.now() }, desktop)
  if (!result.ok) throw Object.assign(new Error(result.error), { code: 'MAKE_KITS_SAVE_FAILED' })
}

export function makeKitStorageKey(): string {
  return MAKE_KITS_KEY
}
