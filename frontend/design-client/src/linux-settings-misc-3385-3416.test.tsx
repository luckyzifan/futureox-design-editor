// @vitest-environment jsdom
// Linux zh-CN settings, export preset, print dialog, image-key and library-time
// regressions (#3385 #3388 #3389 #3390 #3400 #3401 #3413 #3414 #3415 #3416).
// DOM/CSS contracts in jsdom only: no Electron/Linux GUI, pixel layout or font
// measurement is claimed here.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AgentSettings } from './design-ai/AgentSettings'
import { DesignImageAssistant } from './design-ai/DesignImageAssistant'
import type { DesignAiBridge } from './design-ai/types'
import { ExportPresetsManager } from './ExportPresetsManager'
import { LocalHome } from './LocalHome'
import { PrintDialog } from './PrintDialog'
import { SettingsDialog } from './SettingsDialog'
import { WorkspaceLibrary } from './WorkspaceLibrary'
import { Editor } from './engine'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'
import { PAGE_MEMORY_PREFERENCE_KEY, pageMemoryPreference } from './page-memory-preference'
import { exportPresetsPreference } from './export-presets'
import { formatLocalTimestamp, translateProfessional } from './professional-dialog-messages'
import type { DesktopBridge } from './desktop'
import type { DesktopSession } from './desktop-session'
import type { HomeSource } from './local-home-source'
import type { RenderedPrintSheet } from './print-setup'

let root: Root | undefined
let host: HTMLDivElement
const editors: Editor[] = []

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
  pageMemoryPreference.reset()
  exportPresetsPreference.reset()
  localStorage.clear()
  if (typeof Element.prototype.scrollTo !== 'function') Element.prototype.scrollTo = () => {}
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host.remove()
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  pageMemoryPreference.reset()
  exportPresetsPreference.reset()
  Reflect.deleteProperty(window, 'coreDesktop')
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function makeEditor() {
  const doc = blank('Misc QA')
  const rect = node('rectangle', 0, 0, 100, 100)
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  const frame = node('frame', 10, 10, 300, 200)
  frame.name = 'Page 1'
  doc.nodes[frame.id] = frame
  doc.pages[0].children.push(frame.id)
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([frame.id])
  return editor
}

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

function key(target: EventTarget, value: string) {
  return act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }))
  })
}

test('#3385 zh-CN saved connections hide the internal local id and keep product-named ids', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
    version: 1,
    designAgent: {
      async status() {
        return {
          status: 'ok' as const,
          providers: [
            { id: 'local', name: '本机模式', kind: 'local', model: '本机规则', base_url: '', active: true, has_secret: false },
            { id: 'ccswitch', name: 'CC Switch', kind: 'cc_switch', model: 'gpt-5.4', base_url: '', active: false, has_secret: false },
          ],
        }
      },
    },
  }
  await act(async () => { root!.render(<AgentSettings />) })
  await flush()
  const rows = [...document.querySelectorAll<HTMLLIElement>('[aria-label="已保存的连接"] li')]
  const localRow = rows.find(row => row.textContent?.includes('本机模式'))!
  const localSummary = localRow.querySelector<HTMLElement>('.agent-saved-summary')!
  expect(localSummary.textContent).toBe('使用中 · 本机模式 · 本机规则')
  expect(localSummary.textContent).not.toMatch(/\blocal\b/i)
  const ccRow = rows.find(row => row.textContent?.includes('CC Switch'))!
  expect(ccRow.querySelector<HTMLElement>('.agent-saved-summary')!.textContent).toContain('CC Switch · cc_switch · gpt-5.4')
})

test('#3414 zh-CN key label, advanced options and backup-key copy are localized with English catalog parity', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
    version: 1,
    designAgent: { async status() { return { status: 'ok' as const, providers: [] } } },
  }
  await act(async () => { root!.render(<AgentSettings />) })
  await flush()
  const secret = document.querySelector<HTMLInputElement>('input[aria-label="密钥"]')!
  expect(secret.closest('label')!.textContent).toBe('API 密钥')
  expect(secret.closest('label')!.textContent).not.toMatch(/API key/)
  const kind = document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="连接类型"]')!
  await act(async () => { kind.click() })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="agent-kind-menu"] [role="option"][data-value="token_plan"]')!.click()
  })
  expect(secret.closest('label')!.textContent).toBe('套餐令牌 / Coding Plan 密钥')
  expect(secret.closest('label')!.textContent).not.toMatch(/Key/)
  const details = document.querySelector<HTMLDetailsElement>('details.dialog-details')!
  expect(details.querySelector('summary')!.textContent).toBe('高级选项（多密钥自动轮询 / 完整 URL）')
  expect(details.textContent).not.toMatch(/\bKey\b/)
  expect(details.querySelector('textarea')!.placeholder).toBe('可选：每行填一个备用密钥')
  expect(details.querySelector('textarea')!.getAttribute('aria-label')).toBe('备用密钥池')
  expect(translateProfessional('API 密钥', 'en')).toBe('API key')
  expect(translateProfessional('套餐令牌 / Coding Plan 密钥', 'en')).toBe('Plan token / Coding Plan Key')
  expect(translateProfessional('高级选项（多密钥自动轮询 / 完整 URL）', 'en')).toBe('Advanced options (multi-key rotation / full URL)')
  expect(translateProfessional('备用密钥池', 'en')).toBe('Backup key pool')
  expect(translateProfessional('可选：每行填一个备用密钥', 'en')).toBe('Optional: enter one backup key per line')
  expect(translateProfessional('备用 API 密钥池（每行一个，遇到 401/402/403/429 在首字前自动静默切换）', 'en'))
    .toBe('Backup API key pool (one per line; silently rotates before first token on 401/402/403/429)')
})

test('#3416 zh-CN image key placeholder is localized while English stays API key', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const editor = makeEditor()
  const bridge = {
    async status() { return { status: 'ok' as const, configured: false, busy: false, maxVariants: 4 } },
    async configure() { return { status: 'ok' as const, configured: true, busy: false, maxVariants: 4 } },
    async run() { throw new Error('not used') },
    async cancel() { return { status: 'ok' as const } },
  } as unknown as DesignAiBridge
  await act(async () => { root!.render(<DesignImageAssistant editor={editor} bridge={bridge} />) })
  await flush()
  const input = document.querySelector<HTMLInputElement>('input[aria-label="火山方舟 API Key"]')!
  expect(input.placeholder).toBe('API 密钥')
  expect(input.placeholder).not.toMatch(/API Key/)
  await act(async () => interfacePreference.set({ locale: 'en' }))
  const english = document.querySelector<HTMLInputElement>('input[aria-label="Volcengine Ark API key"]')!
  expect(english.placeholder).toBe('API key')
})

test('#3388 #3389 #3390 #3401 export preset descriptions keep each item in one nowrap element', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  await act(async () => { root!.render(<ExportPresetsManager />) })
  const items = (presetId: string) => [...document.querySelectorAll<HTMLElement>(`[data-preset-id="${presetId}"] small .export-preset-description-item`)]
  const android = items('android')
  expect(android).toHaveLength(5)
  expect(android.some(el => el.textContent?.includes('3x (前缀 xxhdpi/) PNG'))).toBe(true)
  expect(android.some(el => el.textContent?.includes('4x (前缀 xxxhdpi/) PNG'))).toBe(true)
  expect(android.some(el => el.textContent?.trim().startsWith('PNG'))).toBe(false)
  expect(items('ios').some(el => el.textContent?.includes('3x (@3x) PNG'))).toBe(true)
  expect(items('web').some(el => el.textContent?.includes('2x (@2x) WEBP'))).toBe(true)
  expect(document.querySelector('[data-preset-id="android"] small')!.textContent)
    .toBe('1x (前缀 mdpi/) PNG · 1.5x (前缀 hdpi/) PNG · 2x (前缀 xhdpi/) PNG · 3x (前缀 xxhdpi/) PNG · 4x (前缀 xxxhdpi/) PNG')

  const css = readFileSync(new FileURL('./export-presets-manager.css', import.meta.url), 'utf8')
  const itemRule = css.match(/\.export-preset-description-item\s*\{[^}]*\}/)?.[0] ?? ''
  expect(itemRule).toContain('display: inline-block')
  expect(itemRule).toContain('white-space: nowrap')

  // The settings “导出预设” surface renders the same manager, so it keeps
  // the same whole-item wrapping for Android (#3401).
  const editor = makeEditor()
  await act(async () => { root!.render(<SettingsDialog editor={editor} onClose={() => {}} initialSection="exports" />) })
  const settingsItems = items('android')
  expect(settingsItems).toHaveLength(5)
  expect(settingsItems.some(el => el.textContent?.includes('3x (前缀 xxhdpi/) PNG'))).toBe(true)
  expect(settingsItems.some(el => el.textContent?.trim().startsWith('PNG'))).toBe(false)
})

test('#3400 local library, history rows and local home format zh-CN timestamps without US dates or AM/PM', async () => {
  const ts = Date.UTC(2026, 11, 16, 16, 3, 11)
  expect(formatLocalTimestamp(ts, 'zh-CN')).toBe(new Date(ts).toLocaleString('zh-CN'))
  expect(formatLocalTimestamp(ts, 'zh-CN')).not.toMatch(/\b(?:AM|PM)\b/)
  expect(formatLocalTimestamp(ts, 'en')).toBe(new Date(ts).toLocaleString('en-US'))

  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = { id: 'doc-1', name: '01有料素材', revision: 1, updatedAt: ts, deleted: false, hash: 'h' }
  const session = {
    activeDocumentId: 'other',
    status: { error: '' },
    listWorkspace: vi.fn(async () => ({ status: 'ok' as const, documents: [doc] })),
    listRevisions: vi.fn(async () => ({ status: 'ok' as const, revisions: [doc], hasMore: false })),
    openWorkspace: vi.fn(async () => false),
    trashWorkspace: vi.fn(),
    restoreWorkspace: vi.fn(),
  } as unknown as DesktopSession
  await act(async () => { root!.render(<WorkspaceLibrary session={session} onClose={() => {}} />) })
  await vi.waitFor(() => expect(document.body.textContent).toContain('01有料素材'))
  const row = [...document.querySelectorAll<HTMLElement>('.local-file-row')].find(el => el.textContent?.includes('01有料素材'))!
  expect(row.textContent).toContain(`版本 1 · ${new Date(ts).toLocaleString('zh-CN')}`)
  expect(row.textContent).not.toMatch(/\b(?:AM|PM)\b/)

  const source: HomeSource = {
    kind: 'web-local',
    list: vi.fn(async () => [{ id: 't1', name: '01有料素材', revision: 1, updatedAt: ts, deleted: false }]),
    open: vi.fn(async () => true),
  }
  await act(async () => {
    root!.render(<LocalHome source={source} ready currentName="01有料素材" onResume={() => {}} onNew={async () => true} onOpenFile={async () => 'pending'} onSettings={() => {}} />)
    await Promise.resolve()
  })
  const meta = document.querySelector('.local-home-file small')!
  expect(meta.textContent).toBe(`版本 1 · 更新于 ${new Date(ts).toLocaleString('zh-CN')}`)
  expect(meta.textContent).not.toMatch(/\b(?:AM|PM)\b/)
})

test('#3413 print dialog uses the in-app rounded menu for paper size and removes native selects', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const editor = makeEditor()
  const renderSheet = async (plan: { id: string; title: string; pageName: string; width: number; height: number }): Promise<RenderedPrintSheet> => ({
    id: plan.id,
    title: plan.title,
    pageName: plan.pageName,
    dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    width: plan.width,
    height: plan.height,
  })
  await act(async () => { root!.render(<PrintDialog editor={editor} initialMode="print" onClose={() => {}} renderSheet={renderSheet} />) })
  await flush()
  const dialog = document.querySelector<HTMLElement>('.print-dialog')!
  expect(dialog.querySelectorAll('select')).toHaveLength(0)
  const trigger = dialog.querySelector<HTMLButtonElement>('[data-testid="print-paper-size"]')!
  expect(trigger.getAttribute('role')).toBe('combobox')
  expect(trigger.getAttribute('aria-label')).toBe('纸张尺寸')
  expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
  expect(trigger.textContent).toContain('A4 (210 × 297 mm)')

  // Keyboard opens the menu on the current item, moves the highlight and commits.
  trigger.focus()
  await key(trigger, 'ArrowDown')
  const keyboardMenu = dialog.querySelector<HTMLElement>('[data-testid="print-paper-size-menu"]')!
  expect(keyboardMenu.getAttribute('role')).toBe('listbox')
  expect(keyboardMenu.className).toContain('app-select-menu')
  await key(trigger, 'ArrowDown')
  expect(keyboardMenu.querySelector('.is-active')?.getAttribute('data-value')).toBe('A3')
  await key(trigger, 'Enter')
  expect(dialog.querySelector('[data-testid="print-paper-size-menu"]')).toBeNull()
  expect(trigger.textContent).toContain('A3 (297 × 420 mm)')

  // Mouse/touch selection lists every preset and updates the sheet dimensions.
  await act(async () => { trigger.click() })
  const menu = dialog.querySelector<HTMLElement>('[data-testid="print-paper-size-menu"]')!
  expect(menu.closest('[role="dialog"]')).toBe(dialog)
  expect([...menu.querySelectorAll('[role="option"]')].map(el => el.textContent?.trim())).toEqual([
    'A4 (210 × 297 mm)',
    'A3 (297 × 420 mm)',
    'Letter (8.5 × 11 in)',
    'Legal (8.5 × 14 in)',
    'Tabloid (11 × 17 in)',
    '自定义尺寸 (mm)',
  ])
  expect(menu.querySelector('[role="option"][aria-selected="true"]')?.textContent?.trim()).toBe('A3 (297 × 420 mm)')
  await act(async () => { menu.querySelector<HTMLButtonElement>('[role="option"][data-value="Letter"]')!.click() })
  expect(dialog.querySelector('[data-testid="print-paper-size-menu"]')).toBeNull()
  expect(trigger.textContent).toContain('Letter (8.5 × 11 in)')
  expect(dialog.querySelector('.dialog-badge')!.textContent).toContain('215.9 × 279.4 mm')

  // Custom size still reveals the millimetre fields.
  await act(async () => { trigger.click() })
  await act(async () => { dialog.querySelector<HTMLButtonElement>('[data-testid="print-paper-size-menu"] [role="option"][data-value="custom"]')!.click() })
  expect(trigger.textContent).toContain('自定义尺寸 (mm)')
  expect(dialog.querySelector('input[aria-label="自定义纸张宽度"]')).not.toBeNull()

  const css = readFileSync(new FileURL('./app-select.css', import.meta.url), 'utf8')
  const menuRule = css.match(/\.app-select-menu\s*\{[^}]*\}/)?.[0] ?? ''
  expect(menuRule).toContain('border-radius: 8px')
  expect(menuRule).toContain('background: var(--workspace-panel')
  expect(css).toMatch(/\.app-select-menu > button\.app-select-option\s*\{[^}]*border-radius:\s*6px/)
})

test('#3415 settings cache memory dropdown uses the in-app rounded menu and keeps keyboard/status behavior', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const editor = makeEditor()
  await act(async () => { root!.render(<SettingsDialog editor={editor} onClose={() => {}} />) })
  const tab = [...document.querySelectorAll<HTMLButtonElement>('.settings-dialog [role="tab"]')].find(el => el.textContent?.trim() === '画布辅助')!
  await act(async () => { tab.click() })
  const dialog = document.querySelector<HTMLElement>('.settings-dialog')!
  const row = [...dialog.querySelectorAll<HTMLElement>('.settings-select-row')].find(el => el.textContent?.includes('缓存内存'))!
  expect(row.querySelector('select')).toBeNull()
  const trigger = row.querySelector<HTMLButtonElement>('[data-testid="settings-memory-tier"]')!
  expect(trigger.getAttribute('role')).toBe('combobox')
  expect(trigger.getAttribute('aria-label')).toBe('缓存内存')
  expect(trigger.getAttribute('aria-describedby')).toBeTruthy()
  expect(trigger.textContent).toContain('均衡：96 MiB，最多 8 个非活动页面')

  await act(async () => { trigger.click() })
  const menu = dialog.querySelector<HTMLElement>('[data-testid="settings-memory-tier-menu"]')!
  expect(menu.getAttribute('role')).toBe('listbox')
  expect(menu.className).toContain('app-select-menu')
  // The menu lives inside the dialog root so the modal focus trap and inert
  // background keep owning it.
  expect(menu.closest('[role="dialog"]')).toBe(dialog)
  const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(options.map(el => el.textContent?.trim())).toEqual([
    '节省：32 MiB，最多 3 个非活动页面',
    '均衡：96 MiB，最多 8 个非活动页面',
    '更多：192 MiB，最多 16 个非活动页面',
  ])
  expect(options.find(el => el.getAttribute('aria-selected') === 'true')?.textContent?.trim()).toBe('均衡：96 MiB，最多 8 个非活动页面')
  await act(async () => { options.find(el => el.dataset.value === 'expanded')!.click() })
  expect(dialog.querySelector('[data-testid="settings-memory-tier-menu"]')).toBeNull()
  expect(pageMemoryPreference.getSnapshot()).toBe('expanded')
  expect(localStorage.getItem(PAGE_MEMORY_PREFERENCE_KEY)).toBe('expanded')
  expect(trigger.textContent).toContain('更多：192 MiB，最多 16 个非活动页面')
  expect(dialog.querySelector('.settings-status')!.textContent).toBe('页面缓存偏好已保存。')

  // Arrow keys move only the highlight; Escape closes the menu without closing
  // the dialog or changing the preference; Enter commits the highlighted row.
  trigger.focus()
  await key(trigger, 'ArrowUp')
  expect(dialog.querySelector('[data-testid="settings-memory-tier-menu"]')).not.toBeNull()
  await key(trigger, 'ArrowUp')
  expect(dialog.querySelector('[data-testid="settings-memory-tier-menu"] .is-active')?.getAttribute('data-value')).toBe('balanced')
  await key(trigger, 'Escape')
  expect(dialog.querySelector('[data-testid="settings-memory-tier-menu"]')).toBeNull()
  expect(document.querySelector('.settings-dialog')).not.toBeNull()
  expect(pageMemoryPreference.getSnapshot()).toBe('expanded')
  await key(trigger, 'ArrowDown')
  await key(trigger, 'ArrowUp')
  await key(trigger, 'Enter')
  expect(dialog.querySelector('[data-testid="settings-memory-tier-menu"]')).toBeNull()
  expect(pageMemoryPreference.getSnapshot()).toBe('balanced')
  expect(trigger.textContent).toContain('均衡：96 MiB，最多 8 个非活动页面')
})
