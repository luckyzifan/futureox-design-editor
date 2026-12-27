/** Context image AI actions for the selected image layer (Figma 126 parity):
 * Remove background (non-destructive foreground/background layers) and Boost
 * resolution. Both reuse the host-owned Seedream bridge and fail closed with an
 * explicit message when no key is configured. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from '../engine'
import { desktopBridge } from '../desktop'
import { lockedSelectionIds } from '../canvas-menu-model'
import { useEditorReadOnly } from '../editor-selectors'
import { isProtectedPage } from '../fig-document'
import { figmaDevMode, useFigmaDevMode } from '../figma-dev-mode'
import { useProfessionalDialogText } from '../professional-dialog-messages'
import { interfacePreference, type InterfaceLocale } from '../interface-preference'
import { captureDesignAiOwner, designAiAnchor, importDesignAiLayers, pngImageDimensions, selectedDesignAiImage } from './import-layers'
import { requestAgentSettings } from './design-agent-dock'
import type { DesignAiBridge } from './types'

export type DesignImageAiAction = 'remove-background' | 'boost-resolution'
export type DesignImageAiIsolateAction = 'isolate-object'
export type DesignImageAiPlannedAction = 'erase-object'
/** Menu-level actions: the two direct jobs plus the generate/edit entry that
 * opens the image panel and the Figma 126 object actions. `erase-object` is
 * intentionally admitted fail-closed until a host-owned local inpainting
 * capability exists; no cloud or network fallback is attempted. */
export type DesignImageAiMenuAction = DesignImageAiAction | 'make-image' | DesignImageAiIsolateAction | DesignImageAiPlannedAction

const LABELS: Readonly<Record<DesignImageAiAction, readonly [string, string]>> = {
  'remove-background': ['去除背景（AI 抠图）', 'Remove background (AI)'],
  'boost-resolution': ['提升分辨率（AI 超分）', 'Boost resolution (AI)'],
}

const MENU_LABELS: Readonly<Record<DesignImageAiMenuAction, readonly [string, string]>> = {
  'make-image': ['生成 / 改图（AI）', 'Make or edit image (AI)'],
  'isolate-object': ['分离主体（Isolate object）', 'Isolate object'],
  'erase-object': ['擦除对象（Erase object）', 'Erase object'],
  ...LABELS,
}

const ERASE_UNSUPPORTED: Readonly<Record<InterfaceLocale, string>> = {
  'zh-CN': '当前宿主不支持对象擦除 / 局部重绘（需要本机局部重绘能力）',
  en: 'Object erase / local inpainting is not supported by this host (requires a host-owned local inpainting capability)',
}
const LOCKED_IMAGE_REASON: Readonly<Record<InterfaceLocale, string>> = {
  'zh-CN': '选区或父级已锁定',
  en: 'The selection or an ancestor is locked',
}
const BUSY_IMAGE_REASON: Readonly<Record<InterfaceLocale, string>> = {
  'zh-CN': '当前操作正在进行中',
  en: 'Another operation is in progress',
}
const READ_ONLY_IMAGE_REASON: Readonly<Record<InterfaceLocale, string>> = {
  'zh-CN': '当前文档为只读，无法执行图像写入操作',
  en: 'This document is read-only; image edits are unavailable',
}
const DEV_MODE_IMAGE_REASON: Readonly<Record<InterfaceLocale, string>> = {
  'zh-CN': '开发模式只能查看，不能修改文档',
  en: 'Dev Mode is view-only; documents cannot be modified',
}
const PROTECTED_PAGE_IMAGE_REASON: Readonly<Record<InterfaceLocale, string>> = {
  'zh-CN': '当前页面为受保护的外部组件库或内部页，无法写入图层',
  en: 'This page is a protected external library or internal page; switch to an editable page first',
}
const QUICK_ACTIONS_COPY: Readonly<Record<InterfaceLocale, {
  addedLayers: (count: number) => string
  failed: string
  offlineRemoveBg: string
  offlineRemoveBgHint: string
  offlineSummaryHint: string
}>> = {
  'zh-CN': {
    addedLayers: count => `已添加 ${count} 个 AI 图片图层（可撤销）。`,
    failed: '图片 AI 操作失败。',
    offlineRemoveBg: '去除背景（本机离线）',
    offlineRemoveBgHint: '使用 macOS 本机 Vision 离线抠图，无需联网或配置密钥。',
    offlineSummaryHint: 'macOS 本机 Vision 已就绪，可直接离线一键去背景；AI 超分需连接火山方舟密钥。',
  },
  en: {
    addedLayers: count => `Added ${count} AI image ${count === 1 ? 'layer' : 'layers'} (undoable).`,
    failed: 'Image AI action failed.',
    offlineRemoveBg: 'Remove background (Offline)',
    offlineRemoveBgHint: 'Runs offline via macOS on-device Vision (no cloud API key required).',
    offlineSummaryHint: 'Offline macOS Vision ready for one-click Remove Background. Connect Ark API key for Boost Resolution.',
  },
}

export function imageWriteBlockReason(editor: Editor, locale: InterfaceLocale): string | undefined {
  if (editor.readOnly) return READ_ONLY_IMAGE_REASON[locale]
  if (interfacePreference.getSnapshot().uiMode === 'figma' && figmaDevMode()) return DEV_MODE_IMAGE_REASON[locale]
  const pageId = editor.state.page
  if (!editor.state.doc.pages.some(item => item.id === pageId) || isProtectedPage(editor.state.doc, pageId)) {
    return PROTECTED_PAGE_IMAGE_REASON[locale]
  }
  return undefined
}

const ISOLATE_PROMPT = '分离主体：识别并分离画面中的主要对象，输出独立的透明前景主体图层，保持原构图、颜色、边缘与细节不变。'

const PROMPTS: Readonly<Record<DesignImageAiAction, string>> = {
  'remove-background': '去除背景：分离主体与背景，输出透明前景主体层与背景层，保持原构图、颜色与细节不变。',
  'boost-resolution': '提升分辨率：在不改变构图、文字与内容的前提下增强清晰度与细节，输出更高分辨率的版本。',
}

export function designImageAiText(action: DesignImageAiAction): string {
  return LABELS[action][0]
}

export function designImageAiMenuLabel(action: DesignImageAiMenuAction, locale: InterfaceLocale): string {
  return MENU_LABELS[action][locale === 'en' ? 1 : 0]
}

/** Shared admission for ⌘K rows and context menus. Key state stays fail-closed:
 * unconfigured services surface an explicit message, never a silent no-op. */
export function imageAiReason(editor: Editor, locale: InterfaceLocale, desktop = desktopBridge()): string | undefined {
  const blocked = imageWriteBlockReason(editor, locale)
  if (blocked) return blocked
  if (editor.state.busy || editor.interactionActive) return BUSY_IMAGE_REASON[locale]
  if (lockedSelectionIds(editor).length > 0) return LOCKED_IMAGE_REASON[locale]
  if (!selectedDesignAiImage(editor))
    return locale === 'en'
      ? 'Select one layer whose single image fill is an embedded PNG/JPEG'
      : '请先选中一个只含单张嵌入式 PNG / JPEG 图片填充的图层'
  if (!desktop?.designAi)
    return locale === 'en' ? 'Image AI needs the desktop app' : '请使用桌面版连接图片服务'
  return undefined
}

/** Make/Edit image only opens the generator panel, so it needs the desktop
 * bridge but not an existing selection or key: the panel itself guides both. */
export function imageAiMenuReason(editor: Editor, action: DesignImageAiMenuAction, locale: InterfaceLocale, desktop = desktopBridge()): string | undefined {
  const blocked = imageWriteBlockReason(editor, locale)
  if (blocked) return blocked
  if (editor.state.busy || editor.interactionActive) return BUSY_IMAGE_REASON[locale]
  if (action === 'erase-object') {
    const base = imageAiReason(editor, locale, desktop)
    return base ?? ERASE_UNSUPPORTED[locale]
  }
  if (action !== 'make-image') return imageAiReason(editor, locale, desktop)
  return desktop?.designAi ? undefined : locale === 'en' ? 'Image AI needs the desktop app' : '请使用桌面版连接图片服务'
}

/** Opens the docked assistant on its image generation section. */
export function requestDesignImageAssistant() {
  requestAgentSettings('image')
}

/** Runs one explicit image job and imports it atomically. On macOS 14+ with
 * on-device Vision available, remove-background works completely offline
 * without a remote API key; remote Seedream remains used when configured. */
export async function runDesignImageAi(
  editor: Editor,
  action: DesignImageAiAction,
  channel?: DesignAiBridge,
  options?: { provider?: 'auto' | 'local' | 'remote' },
): Promise<{ frameId: string; count: number }> {
  const bridge = channel ?? desktopBridge()?.designAi
  if (!bridge) throw new Error('请使用桌面版连接图片服务后再试。')
  const owner = captureDesignAiOwner(editor)
  owner()
  const image = selectedDesignAiImage(editor)
  if (!image) throw new Error('请先选中一个只含单张嵌入式 PNG / JPEG 图片填充的图层。')
  const status = await bridge.status()
  owner()
  const localVisionReady = status.status === 'ok' && status.localRemoveBackground === true
  const remoteConfigured = status.status === 'ok' && status.configured
  const requestedProvider = options?.provider ?? 'auto'
  const useLocalVision =
    action === 'remove-background' &&
    (requestedProvider === 'local' || (requestedProvider === 'auto' && !remoteConfigured && localVisionReady))

  if (action === 'remove-background') {
    if (requestedProvider === 'local' && !localVisionReady) {
      throw new Error('当前系统不支持 macOS 本机离线抠图（需要 macOS 14 及以上）。')
    }
    if (!useLocalVision && !remoteConfigured) {
      throw new Error('图片服务尚未连接：请打开「AI 设计助手设置 → 图像生成」连接火山方舟图片服务。')
    }
  } else if (!remoteConfigured) {
    throw new Error('图片服务尚未连接：请打开「AI 设计助手设置 → 图像生成」连接火山方舟图片服务。')
  }

  const anchor = designAiAnchor(editor)
  const reply = await bridge.run(
    useLocalVision
      ? {
          requestId: crypto.randomUUID(),
          mode: 'remove-background',
          provider: 'local',
          image,
        }
      : {
          requestId: crypto.randomUUID(),
          mode: action === 'remove-background' ? 'decompose' : 'generate',
          model: 'pro',
          size: '2K',
          prompt: PROMPTS[action],
          image,
        },
  )
  if (reply.status === 'cancelled') throw new Error('图片任务已取消。')
  if (reply.status !== 'ok') throw new Error(reply.message)
  owner()
  return importDesignAiLayers(
    editor,
    reply.result,
    anchor,
    owner,
    pngImageDimensions,
    useLocalVision ? '本机抠图' : 'AI 设计',
  )
}

/** Isolate one subject as an independent transparent layer through the
 * existing host-owned decompose capability. Requires an explicitly configured
 * image service; never falls back to a network or cloud call on its own. */
export async function runDesignImageIsolate(editor: Editor, channel?: DesignAiBridge): Promise<{ frameId: string; count: number }> {
  const bridge = channel ?? desktopBridge()?.designAi
  if (!bridge) throw new Error('请使用桌面版连接图片服务后再试。')
  const owner = captureDesignAiOwner(editor)
  owner()
  const image = selectedDesignAiImage(editor)
  if (!image) throw new Error('请先选中一个只含单张嵌入式 PNG / JPEG 图片填充的图层。')
  const status = await bridge.status()
  owner()
  if (status.status !== 'ok' || !status.configured) {
    throw new Error('图片服务尚未连接：请打开「图像生成」连接火山方舟图片服务。')
  }
  const anchor = designAiAnchor(editor)
  const reply = await bridge.run({
    requestId: crypto.randomUUID(),
    mode: 'decompose',
    model: 'pro',
    size: '2K',
    prompt: ISOLATE_PROMPT,
    image,
  })
  if (reply.status === 'cancelled') throw new Error('图片任务已取消。')
  if (reply.status !== 'ok') throw new Error(reply.message)
  owner()
  return importDesignAiLayers(editor, reply.result, anchor, owner, pngImageDimensions, '分离主体')
}

/** Menu router: make-image opens the panel, isolate uses decompose, erase is
 * fail-closed on this host, and the rest run one atomic job. */
export async function runDesignImageAiMenu(editor: Editor, action: DesignImageAiMenuAction, channel?: DesignAiBridge): Promise<{ frameId?: string; count?: number; opened?: boolean }> {
  if (action === 'make-image') {
    requestDesignImageAssistant()
    return { opened: true }
  }
  if (action === 'erase-object') throw new Error(ERASE_UNSUPPORTED['zh-CN'])
  if (action === 'isolate-object') return runDesignImageIsolate(editor, channel)
  return runDesignImageAi(editor, action, channel)
}

/** Inspector quick actions. On macOS 14+ with on-device Vision ready, Remove
 * Background is enabled offline out-of-the-box without a remote API key. */
export function ImageAiQuickActions({ editor }: { editor: Editor }) {
  const { locale, tr } = useProfessionalDialogText()
  const copy = QUICK_ACTIONS_COPY[locale]
  const readOnly = useEditorReadOnly(editor)
  const devMode = useFigmaDevMode()
  useSyncExternalStore(editor.subscribe, editor.panelSnapshot ?? (() => editor.state))
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [localVision, setLocalVision] = useState(false)
  const [busy, setBusy] = useState<DesignImageAiAction | null>(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    const bridge = desktopBridge()?.designAi
    if (!bridge) { setConfigured(false); setLocalVision(false); return }
    void bridge.status().then(res => {
      if (alive.current) {
        setConfigured(res.status === 'ok' && res.configured)
        setLocalVision(res.status === 'ok' && res.localRemoveBackground === true)
      }
    }).catch(() => {
      if (alive.current) { setConfigured(false); setLocalVision(false) }
    })
    return () => { alive.current = false }
  }, [])
  void readOnly
  void devMode
  const writeBlockReason = imageWriteBlockReason(editor, locale)
  const selected = !writeBlockReason && !!selectedDesignAiImage(editor)
  const actionDisabled = (action: DesignImageAiAction) => {
    if (busy !== null || Boolean(writeBlockReason) || !selected) return true
    if (action === 'remove-background') return configured !== true && !localVision
    return configured !== true
  }
  const actionReason = (action: DesignImageAiAction) => {
    if (writeBlockReason) return writeBlockReason
    if (!selected) return tr('请选中一个带嵌入式图片填充的图层。')
    if (action === 'remove-background' && localVision && configured !== true) {
      return copy.offlineRemoveBgHint
    }
    if (configured === false) {
      return tr('图片服务尚未连接：请打开「AI 设计助手设置 → 图像生成」连接火山方舟图片服务。')
    }
    return undefined
  }
  const summaryHint = writeBlockReason
    ? writeBlockReason
    : !selected
      ? tr('请选中一个带嵌入式图片填充的图层。')
      : configured === false && localVision
        ? copy.offlineSummaryHint
        : configured === false
          ? tr('图片服务尚未连接：请打开「AI 设计助手设置 → 图像生成」连接火山方舟图片服务。')
          : undefined
  const run = async (action: DesignImageAiAction) => {
    if (busy || imageWriteBlockReason(editor, locale)) return
    setBusy(action); setError(''); setStatus('')
    try {
      const imported = await runDesignImageAi(editor, action)
      if (!alive.current) return
      setStatus(copy.addedLayers(imported.count))
    } catch (failure) {
      if (!alive.current) return
      setError(failure instanceof Error ? failure.message : copy.failed)
    } finally {
      if (alive.current) setBusy(null)
    }
  }
  return <div className="design-ai-image-actions" data-design-ai="image-actions" data-local-vision={localVision ? 'ready' : 'unavailable'}>
    <div className="design-ai-actions">
      <button
        type="button"
        data-image-ai="make-image"
        disabled={busy !== null || Boolean(writeBlockReason)}
        title={writeBlockReason}
        onClick={() => { if (!imageWriteBlockReason(editor, locale)) requestDesignImageAssistant() }}
      >
        {tr('生成 / 改图（AI）')}
      </button>
      {(Object.keys(LABELS) as DesignImageAiAction[]).map(action => {
        const offlineRemoveBg = action === 'remove-background' && localVision && configured !== true
        const label = offlineRemoveBg
          ? copy.offlineRemoveBg
          : tr(designImageAiText(action))
        return (
          <button
            key={action}
            type="button"
            data-image-ai={action}
            disabled={actionDisabled(action)}
            title={actionReason(action)}
            onClick={() => void run(action)}
          >
            {busy === action ? tr('处理中…') : label}
          </button>
        )
      })}
    </div>
    {summaryHint && <p role="status" className="settings-help">{summaryHint}</p>}
    {status && <p role="status">{status}</p>}
    {error && <p role="alert">{tr(error)}</p>}
  </div>
}