// @vitest-environment jsdom
// Regression coverage for Linux zh-CN follow-up UI issues #3459-#3463:
// routing/privacy selects use the shared in-app listbox (AppSelect) portaled in
// the settings dialog and flip inside the scroll content so they never cover
// Done; zh wording drops English Token/Auto/Ask/Plan; print preview captions
// wrap instead of truncating with an ellipsis.
//
// jsdom/DOM and CSS contracts only: no Linux Electron window or pixel run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { interfacePreference } from './interface-preference'
import { Editor } from './engine'
import { blank, node } from './model'
import { PrintDialog } from './PrintDialog'
import { translateAgent } from './design-ai/agent-english'
import { RoutingPrivacySection, type ProviderLite } from './design-ai/SettingsSections'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let mount: HTMLDivElement | undefined

const remoteProviders: ProviderLite[] = [
  { id: 'api-claude', name: 'Claude', kind: 'api', model: 'claude-sonnet', active: true },
  { id: 'api-gpt', name: 'GPT', kind: 'api', model: 'gpt-5.4', active: false },
]

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  mount?.remove()
  mount = undefined
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

async function render(element: React.ReactNode) {
  await act(async () => { root!.render(element) })
  await flush()
}

async function setLocale(locale: 'zh-CN' | 'en') {
  await act(async () => { interfacePreference.set({ locale }) })
}

function domRect(left: number, top: number, width: number, height: number): DOMRect {
  return { x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON() { return {} } } as DOMRect
}

test('#3459 add-backup select is an in-app listbox portaled in the dialog instead of a native select', async () => {
  await render(
    <div role="dialog" className="settings-dialog">
      <div className="settings-content">
        <RoutingPrivacySection providers={remoteProviders} onNotify={() => {}} />
      </div>
    </div>,
  )
  expect(mount!.querySelectorAll('select')).toHaveLength(0)
  const trigger = mount!.querySelector<HTMLButtonElement>('button[aria-label="添加备用连接"]')!
  expect(trigger.getAttribute('role')).toBe('combobox')
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(trigger.textContent).toContain('+ 添加备用连接…')

  await act(async () => { trigger.click() })
  const dialog = mount!.querySelector<HTMLElement>('[role="dialog"]')!
  const listbox = dialog.querySelector<HTMLElement>('[role="listbox"]')!
  expect(listbox).toBeTruthy()
  expect(listbox.className).toContain('app-select-menu')
  expect(listbox.getAttribute('aria-label')).toBe('添加备用连接')
  expect(listbox.closest('[role="dialog"]')).toBe(dialog)
  const options = [...listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(options.map(option => option.textContent?.trim())).toEqual([
    '+ 添加备用连接…',
    'Claude (claude-sonnet)',
    'GPT (gpt-5.4)',
  ])
  expect(options[0].getAttribute('aria-selected')).toBe('true')

  await act(async () => { options[1].click() })
  expect(mount!.querySelector('[role="listbox"]')).toBeNull()
  expect(trigger.textContent).toContain('+ 添加备用连接…')
  expect(mount!.querySelector('.nomi-fallback-list')!.textContent).toContain('Claude · claude-sonnet')

  await act(async () => { trigger.click() })
  const remaining = [...mount!.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
  expect(remaining.map(option => option.textContent?.trim())).toEqual(['+ 添加备用连接…', 'GPT (gpt-5.4)'])
})

test('#3459/#3460 routing selects flip above inside the settings content instead of covering the footer', async () => {
  const original = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains('settings-content')) return domRect(164, 100, 516, 440)
    if (this.tagName === 'BUTTON' && this.getAttribute('aria-label') === '默认写入权限模式') return domRect(200, 480, 463, 30)
    if (this.tagName === 'BUTTON' && this.getAttribute('aria-label') === '添加备用连接') return domRect(300, 150, 180, 30)
    return original.call(this)
  })
  await render(
    <div role="dialog" className="settings-dialog">
      <div className="settings-content" style={{ overflowY: 'auto' }}>
        <RoutingPrivacySection providers={remoteProviders} onNotify={() => {}} />
      </div>
      <footer className="settings-footer"><button type="button">完成</button></footer>
    </div>,
  )
  // .settings-content spans y 100..540; the footer with Done starts at 540.
  const footerTop = 540
  const permission = mount!.querySelector<HTMLButtonElement>('button[aria-label="默认写入权限模式"]')!
  await act(async () => { permission.click() })
  const flipped = mount!.querySelector<HTMLElement>('.app-select-menu')!
  const flippedTop = Number.parseFloat(flipped.style.top)
  const flippedHeight = Number.parseFloat(flipped.style.maxHeight)
  expect(mount!.querySelector('[role="dialog"]')!.contains(flipped)).toBe(true)
  expect(flippedTop).toBe(376)
  expect(flippedTop + flippedHeight).toBeLessThanOrEqual(footerTop)
  await act(async () => {
    permission.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(mount!.querySelector('.app-select-menu')).toBeNull()

  const adder = mount!.querySelector<HTMLButtonElement>('button[aria-label="添加备用连接"]')!
  await act(async () => { adder.click() })
  const below = mount!.querySelector<HTMLElement>('.app-select-menu')!
  const belowTop = Number.parseFloat(below.style.top)
  expect(belowTop).toBe(184)
  expect(belowTop + Number.parseFloat(below.style.maxHeight)).toBeLessThanOrEqual(footerTop)
})

test('#3460 permission mode and sensitive-type actions are in-app listboxes', async () => {
  await render(
    <div role="dialog">
      <RoutingPrivacySection providers={[]} onNotify={() => {}} />
    </div>,
  )
  expect(mount!.querySelectorAll('select')).toHaveLength(0)
  expect(mount!.querySelectorAll('.nomi-privacy-row [role="combobox"]')).toHaveLength(6)

  const permission = mount!.querySelector<HTMLButtonElement>('button[aria-label="默认写入权限模式"]')!
  expect(permission.textContent).toContain('自动执行 — 自动读写画布，保留单步撤销')
  await act(async () => { permission.click() })
  const permissionMenu = mount!.querySelector<HTMLElement>('[role="listbox"][aria-label="默认写入权限模式"]')!
  expect(permissionMenu).toBeTruthy()
  const permissionOptions = [...permissionMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(permissionOptions.map(option => option.textContent?.trim())).toEqual([
    '自动执行 — 自动读写画布，保留单步撤销',
    '写入前确认 — 读取自动执行，画布修改前弹窗确认',
    '只读规划 — 仅分析与审计，拦截一切画布写入',
  ])
  expect(permissionOptions[0].getAttribute('aria-selected')).toBe('true')
  await act(async () => { permissionOptions[2].click() })
  expect(mount!.querySelector('[role="listbox"]')).toBeNull()
  expect(permission.textContent).toContain('只读规划 — 仅分析与审计，拦截一切画布写入')

  const customAction = mount!.querySelector<HTMLButtonElement>('button[aria-label="自定义敏感词处理方式"]')!
  expect(customAction.textContent).toContain('脱敏替换')
  await act(async () => { customAction.click() })
  const actionMenu = mount!.querySelector<HTMLElement>('[role="listbox"][aria-label="自定义敏感词处理方式"]')!
  expect(actionMenu).toBeTruthy()
  expect(actionMenu.className).toContain('app-select-menu')
  const actionOptions = [...actionMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(actionOptions.map(option => option.textContent?.trim())).toEqual(['脱敏替换', '仅记录告警', '阻止外发'])
  await act(async () => { actionOptions[2].click() })
  expect(customAction.textContent).toContain('阻止外发')

  const css = readFileSync(new FileURL('./app-select.css', import.meta.url), 'utf8')
  expect(css).toMatch(/\.nomi-privacy-row > \.app-select \{[^}]*flex: none/)
  expect(css).toMatch(/\.agent-settings-grid \.app-select > \.app-select-trigger \{[^}]*width: 100%/)
})

test('#3461 zh routing and privacy copy drops English Token while English keeps token wording', async () => {
  await render(<RoutingPrivacySection providers={[]} onNotify={() => {}} />)
  const text = mount!.textContent || ''
  expect(text).toContain('上下文自动压缩阈值（词元）')
  expect(text).not.toContain('上下文自动压缩阈值（Token）')
  expect(text).toContain('密钥/私钥/令牌替换为确定性占位符')
  expect(text).not.toContain('密钥/私钥/Token')
  expect(text).toContain('{{KIND_tag8}}')
  expect(text).toContain('不破坏 KV 缓存')
  expect(text).toContain('在 Rust 网关层')
  expect(text).toContain('手工登记的内部代号 / 令牌')
  expect(text).not.toContain('手工登记的内部代号 / Token')
  expect(text).toContain('脱敏效果实时试跑（纯本地校验，不消耗模型词元）')
  expect(text).not.toContain('不消耗模型 Token')
  const placeholder = mount!.querySelector<HTMLTextAreaElement>('textarea[aria-label="自定义敏感词"]')!.placeholder
  expect(placeholder).toBe('例如：内部项目代号或私有令牌')
  expect(placeholder).not.toContain('Token')

  await setLocale('en')
  const english = mount!.textContent || ''
  expect(english).toContain('Context compaction threshold (tokens)')
  expect(english).toContain('Replaces API keys, private keys, and tokens with deterministic placeholders')
  expect(english).toContain('Registered internal codename / Token')
  expect(english).toContain('Try redaction locally (no model tokens)')
  expect(mount!.querySelector<HTMLTextAreaElement>('textarea[aria-label="Custom secrets"]')!.placeholder)
    .toBe('For example: an internal codename or private token')
})

test('#3462 zh permission mode names drop English Auto, Ask and Plan while the English catalog keeps them', async () => {
  await render(<RoutingPrivacySection providers={[]} onNotify={() => {}} />)
  const text = mount!.textContent || ''
  expect(text).not.toContain('（Auto）')
  expect(text).not.toContain('（Ask）')
  expect(text).not.toContain('（Plan）')
  const permission = mount!.querySelector<HTMLButtonElement>('button[aria-label="默认写入权限模式"]')!
  expect(permission.textContent).toContain('自动执行 — 自动读写画布，保留单步撤销')
  expect(permission.textContent).not.toMatch(/\b(Auto|Ask|Plan)\b/)
  await act(async () => { permission.click() })
  const options = [...document.querySelectorAll<HTMLButtonElement>('.app-select-menu [role="option"]')]
  expect(options.map(option => option.textContent?.trim())).toEqual([
    '自动执行 — 自动读写画布，保留单步撤销',
    '写入前确认 — 读取自动执行，画布修改前弹窗确认',
    '只读规划 — 仅分析与审计，拦截一切画布写入',
  ])
  for (const option of options) expect(option.textContent).not.toMatch(/\b(Auto|Ask|Plan)\b/)
  expect(translateAgent('自动执行 — 自动读写画布，保留单步撤销', 'en'))
    .toBe('Auto — read and write the canvas, with one-step undo')
  expect(translateAgent('写入前确认 — 读取自动执行，画布修改前弹窗确认', 'en'))
    .toBe('Ask — reads run automatically; canvas edits ask first')
  expect(translateAgent('只读规划 — 仅分析与审计，拦截一切画布写入', 'en'))
    .toBe('Plan — analyze and audit only; block canvas writes')

  await setLocale('en')
  expect(permission.textContent).toContain('Auto — read and write the canvas, with one-step undo')
})

test('#3463 print preview captions show full artboard names and wrap instead of ellipsis truncation', async () => {
  const doc = blank('Print captions')
  for (const [index, name] of ['01_Dashboard', '02_E-Commerce_Dashboard', '06_Calendar_Events_Month', '08_E-Mail_Inbox_View'].entries()) {
    const frame = node('frame', index * 360, 0, 300, 200)
    frame.name = name
    doc.nodes[frame.id] = frame
    doc.pages[0].children.push(frame.id)
  }
  const editor = new Editor(doc)
  const renderSheet = vi.fn(async (plan: { id: string; title: string; pageName: string; width: number; height: number }) => ({
    id: plan.id,
    title: plan.title,
    pageName: plan.pageName,
    dataUrl: 'data:image/png;base64,AA==',
    width: plan.width,
    height: plan.height,
  }))
  try {
    await render(<PrintDialog editor={editor} initialMode="print" onClose={() => {}} renderSheet={renderSheet} />)
    const cards = [...document.body.querySelectorAll<HTMLElement>('[data-testid="print-sheet-card"]')]
    expect(cards).toHaveLength(4)
    const captions = cards.map(card => card.lastElementChild as HTMLElement)
    expect(captions.map(caption => caption.textContent)).toEqual([
      '1. 01_Dashboard',
      '2. 02_E-Commerce_Dashboard',
      '3. 06_Calendar_Events_Month',
      '4. 08_E-Mail_Inbox_View',
    ])
    for (const caption of captions) {
      expect(caption.title).toMatch(/^(0[1-8])_/)
      expect(caption.style.whiteSpace).not.toBe('nowrap')
      expect(caption.style.overflow).not.toBe('hidden')
      expect(caption.style.textOverflow).not.toBe('ellipsis')
      expect(caption.style.overflowWrap === 'anywhere' || caption.style.wordBreak === 'break-word').toBe(true)
    }
    expect(readFileSync(new FileURL('./PrintDialog.tsx', import.meta.url), 'utf8')).not.toMatch(/textOverflow:\s*'ellipsis'[\s\S]{0,80}plan\.title/)
  } finally {
    editor.dispose()
  }
})
