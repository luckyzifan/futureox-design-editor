/** Context image AI actions for the selected image layer (Figma 126 parity):
 * Remove background (non-destructive foreground/background layers) and Boost
 * resolution. Both reuse the host-owned Seedream bridge and fail closed with an
 * explicit message when no key is configured. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Editor } from '../engine'
import { desktopBridge } from '../desktop'
import { useProfessionalDialogText } from '../professional-dialog-messages'
import type { InterfaceLocale } from '../interface-preference'
import { captureDesignAiOwner, designAiAnchor, importDesignAiLayers, pngImageDimensions, selectedDesignAiImage } from './import-layers'
import { requestAgentSettings } from './design-agent-dock'
import type { DesignAiBridge } from './types'

export type DesignImageAiAction = 'remove-background' | 'boost-resolution'
/** Menu-level actions: the two direct jobs plus the generate/edit entry that
 * opens the image panel (Figma 126 keeps Make/Edit image in the same Actions
 * surface as the one-click jobs). */
export type DesignImageAiMenuAction = DesignImageAiAction | 'make-image'

const LABELS: Readonly<Record<DesignImageAiAction, readonly [string, string]>> = {
  'remove-background': ['去除背景（AI 抠图）', 'Remove background (AI)'],
  'boost-resolution': ['提升分辨率（AI 超分）', 'Boost resolution (AI)'],
}

const MENU_LABELS: Readonly<Record<DesignImageAiMenuAction, readonly [string, string]>> = {
  'make-image': ['生成 / 改图（AI）', 'Make or edit image (AI)'],
  ...LABELS,
}

const PROMPTS: Readonly<Record<DesignImageAiAction, string>> = {
  'remove-background': '去除背景：分离主体与背景，输出透明前景主体层与背景层，保持原构图、颜色与细节不变。',
  'boost-resolution': '提升分辨率：在不改变构图、文字与内容的前提下增强清晰度与细节，输出更高分辨率的版本。',
}

export function designImageAiLabel(action: DesignImageAiAction, locale: InterfaceLocale): string {
  return LABELS[action][locale === 'en' ? 1 : 0]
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
  if (action !== 'make-image') return imageAiReason(editor, locale, desktop)
  return desktop?.designAi ? undefined : locale === 'en' ? 'Image AI needs the desktop app' : '请使用桌面版连接图片服务'
}

/** Opens the docked assistant on its image generation section. */
export function requestDesignImageAssistant() {
  requestAgentSettings('image')
}

/** Runs one explicit image job and imports it atomically. Throws structured,
 * user-readable errors before any network request when preconditions fail. */
export async function runDesignImageAi(editor: Editor, action: DesignImageAiAction, channel?: DesignAiBridge): Promise<{ frameId: string; count: number }> {
  const bridge = channel ?? desktopBridge()?.designAi
  if (!bridge) throw new Error('请使用桌面版连接图片服务后再试。')
  const image = selectedDesignAiImage(editor)
  if (!image) throw new Error('请先选中一个只含单张嵌入式 PNG / JPEG 图片填充的图层。')
  const status = await bridge.status()
  if (status.status !== 'ok' || !status.configured)
    throw new Error('图片服务尚未连接：请打开「AI 设计助手设置 → 图像生成」连接火山方舟图片服务。')
  const owner = captureDesignAiOwner(editor)
  const anchor = designAiAnchor(editor)
  const reply = await bridge.run({
    requestId: crypto.randomUUID(),
    mode: action === 'remove-background' ? 'decompose' : 'generate',
    model: 'pro',
    size: '2K',
    prompt: PROMPTS[action],
    image,
  })
  if (reply.status === 'cancelled') throw new Error('图片任务已取消。')
  if (reply.status !== 'ok') throw new Error(reply.message)
  owner()
  return importDesignAiLayers(editor, reply.result, anchor, owner, pngImageDimensions)
}

/** Menu router: make-image opens the panel, the rest run one atomic job. */
export async function runDesignImageAiMenu(editor: Editor, action: DesignImageAiMenuAction, channel?: DesignAiBridge): Promise<{ frameId?: string; count?: number; opened?: boolean }> {
  if (action === 'make-image') {
    requestDesignImageAssistant()
    return { opened: true }
  }
  return runDesignImageAi(editor, action, channel)
}

/** Inspector quick actions. Disabled with an explicit hint until the host reports
 * a configured image service; the hint points at the settings entry. */
export function ImageAiQuickActions({ editor }: { editor: Editor }) {
  const { tr } = useProfessionalDialogText()
  useSyncExternalStore(editor.subscribe, editor.panelSnapshot ?? (() => editor.state))
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [busy, setBusy] = useState<DesignImageAiAction | null>(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    const bridge = desktopBridge()?.designAi
    if (!bridge) { setConfigured(false); return }
    void bridge.status().then(res => {
      if (alive.current) setConfigured(res.status === 'ok' && res.configured)
    }).catch(() => { if (alive.current) setConfigured(false) })
    return () => { alive.current = false }
  }, [])
  const selected = !!selectedDesignAiImage(editor)
  const disabled = busy !== null || configured !== true || !selected
  const reason = configured === false
    ? tr('图片服务尚未连接：请打开「AI 设计助手设置 → 图像生成」连接火山方舟图片服务。')
    : !selected ? tr('请选中一个带嵌入式图片填充的图层。') : undefined
  const run = async (action: DesignImageAiAction) => {
    if (busy) return
    setBusy(action); setError(''); setStatus('')
    try {
      const imported = await runDesignImageAi(editor, action)
      setStatus(`已添加 ${imported.count} 个 AI 图片图层（可撤销）。`)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '图片 AI 操作失败。')
    } finally { setBusy(null) }
  }
  return <div className="design-ai-image-actions" data-design-ai="image-actions">
    <div className="design-ai-actions">
      <button type="button" data-image-ai="make-image" disabled={busy !== null} onClick={() => requestDesignImageAssistant()}>
        {tr('生成 / 改图（AI）')}
      </button>
      {(Object.keys(LABELS) as DesignImageAiAction[]).map(action =>
        <button key={action} type="button" disabled={disabled} title={reason} onClick={() => void run(action)}>
          {busy === action ? tr('处理中…') : tr(designImageAiText(action))}
        </button>)}
    </div>
    {reason && <p role="status" className="settings-help">{reason}</p>}
    {status && <p role="status">{tr(status)}</p>}
    {error && <p role="alert">{tr(error)}</p>}
  </div>
}