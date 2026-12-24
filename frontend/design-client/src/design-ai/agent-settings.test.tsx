// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AgentSettings } from './AgentSettings'
import { Editor } from '../engine'
import { blank } from '../model'

const secret = 'synthetic-ui-secret'
const ccSecret = 'synthetic-cc-secret'
const documentName = 'qa-document-must-stay'
const sessionId = 'qa-session-must-stay'
const documentSnapshot = { name: documentName, revision: 7, sessionId, nodes: ['title', 'subtitle'] }

type Provider = { id: string; name: string; kind: string; model: string; base_url: string; active: boolean; has_secret: boolean; secret?: string }
type Call = { method: string; body: unknown }

let root: Root
let mount: HTMLDivElement
let providers: Provider[]
let calls: Call[]
let holdActivate: Promise<void> | null
let failRemove: string

function copyProviders() {
  return providers.map(item => ({ ...item }))
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  providers = [
    { id: 'local', name: '本机', kind: 'local', model: 'grok-local', base_url: '', active: false, has_secret: false },
    { id: 'grok', name: 'Grok', kind: 'api', model: 'grok-4', base_url: 'http://127.0.0.1:9/v1', active: false, has_secret: true, secret },
    { id: 'qa-a', name: 'QA A', kind: 'api', model: 'model-a', base_url: 'http://127.0.0.1:9/v1', active: false, has_secret: true, secret },
    { id: 'qa-b', name: 'QA B', kind: 'token_plan', model: 'model-b', base_url: 'http://127.0.0.1:9/v1', active: true, has_secret: true, secret },
    { id: 'ccswitch', name: 'CC Switch', kind: 'ccswitch', model: 'gpt', base_url: 'http://127.0.0.1:15721/v1', active: false, has_secret: false },
  ]
  calls = []
  holdActivate = null
  failRemove = ''
  const designAgent = {
    async status() {
      calls.push({ method: 'status', body: null })
      return {
        status: 'ok' as const,
        providers: copyProviders(),
        ccswitch: {
          present: true,
          providers: [{ id: 'codex-plan', name: 'Codex plan', app_type: 'codex', current: false, kind: 'codex', model: 'plan', has_secret: true, secret: ccSecret }],
        },
      }
    },
    async activate(body: { id: string; profile_id?: string }) {
      calls.push({ method: 'activate', body })
      if (holdActivate) await holdActivate
      providers.forEach(item => { item.active = item.id === body.id })
      return { status: 'ok' as const }
    },
    async remove(body: { id: string }) {
      calls.push({ method: 'remove', body })
      if (failRemove) return { status: 'error' as const, code: 'AGENT_STORE', message: failRemove }
      const index = providers.findIndex(item => item.id === body.id)
      if (index < 0) return { status: 'error' as const, code: 'AGENT', message: `unknown provider ${body.id}` }
      const [removed] = providers.splice(index, 1)
      if (removed.active) {
        const local = providers.find(item => item.id === 'local')
        if (local) local.active = true
      }
      return { status: 'ok' as const }
    },
    async upsert(body: unknown) { calls.push({ method: 'upsert', body }); return { status: 'ok' as const } },
    async turn(body: unknown) { calls.push({ method: 'turn', body }); return { status: 'ok' as const, turn: {} } },
    async cancel(body: unknown) { calls.push({ method: 'cancel', body }); return { status: 'ok' as const } },
  }
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, renderPolicy: { cpuOnly: true }, designAgent }
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) await act(async () => root.unmount())
  mount?.remove()
  vi.unstubAllGlobals()
})

const savedList = () => document.querySelector<HTMLElement>('[aria-label="已保存的连接"]')!
const row = (name: string) => [...savedList().querySelectorAll('li')].find(item => item.textContent?.includes(name))!
const button = (name: string, label: string) => row(name).querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)
const alert = () => document.querySelector<HTMLElement>('[role="alert"]')

test('saved API and token-plan rows can activate and delete without showing secrets or touching the document', async () => {
  const before = JSON.stringify(documentSnapshot)
  await act(async () => root.render(<AgentSettings />))
  expect(savedList().querySelectorAll('input, select, textarea')).toHaveLength(0)
  expect(button('QA A', '用这条连接')?.textContent).toBe('用这条连接')
  expect(button('QA A', '删除连接')?.textContent).toBe('删除')
  expect(button('QA B', '使用中')?.disabled).toBe(true)
  expect(button('QA B', '删除连接')?.textContent).toBe('删除')
  expect(button('本机', '用这条连接')).toBeTruthy()
  expect(button('本机', '删除连接')).toBeNull()
  expect(button('Grok', '删除连接')).toBeNull()
  expect(button('CC Switch', '删除连接')).toBeNull()
  expect(savedList().querySelectorAll('button').length).toBe(7)
  expect(document.body.textContent).not.toContain(secret)
  expect(document.body.textContent).not.toContain(ccSecret)
  expect(document.body.textContent).not.toContain(documentName)

  expect(button('QA A', '用这条连接')?.classList.contains('agent-connection-action')).toBe(true)
  expect(button('QA A', '删除连接')?.classList.contains('danger')).toBe(true)
  await act(async () => button('QA A', '用这条连接')!.click())
  expect(calls.filter(item => item.method === 'activate').at(-1)).toEqual({ method: 'activate', body: { id: 'qa-a' } })
  expect([...document.querySelectorAll('[role="status"]')].some(item => item.textContent?.includes('已改用「QA A」'))).toBe(true)
  expect(button('QA A', '使用中')?.disabled).toBe(true)
  expect(button('QA B', '用这条连接')?.disabled).toBe(false)
  expect((document.querySelector('input[aria-label="密钥"]') as HTMLInputElement).value).toBe('')

  await act(async () => row('本机').querySelector<HTMLElement>('.agent-saved-summary')!.click())
  expect(calls.filter(item => item.method === 'activate').at(-1)).toEqual({ method: 'activate', body: { id: 'local' } })

  await act(async () => button('QA A', '删除连接')!.click())
  expect(calls.filter(item => item.method === 'remove')).toEqual([{ method: 'remove', body: { id: 'qa-a' } }])
  expect(calls.some(item => item.method === 'turn' || item.method === 'upsert' || item.method === 'cancel')).toBe(false)
  expect(row('QA A')).toBeUndefined()
  expect([...document.querySelectorAll('[role="status"]')].some(item => item.textContent?.includes('已删除「QA A」'))).toBe(true)
  expect(document.body.textContent).not.toContain(secret)
  expect(JSON.stringify(calls)).not.toContain(secret)
  expect(JSON.stringify(calls)).not.toContain(documentName)
  expect(JSON.stringify(calls)).not.toContain(sessionId)
  expect(JSON.stringify(documentSnapshot)).toBe(before)

  const upstream = [...document.querySelector('[aria-label="CC Switch 供应商"]')!.querySelectorAll('button')].find(item => item.textContent === '用这条连接')!
  await act(async () => upstream.click())
  expect(calls.filter(item => item.method === 'activate').at(-1)).toEqual({ method: 'activate', body: { id: 'ccswitch', profile_id: 'codex:codex-plan' } })
  expect(document.body.textContent).not.toContain(ccSecret)
})

test('delete and activate failures stay visible and leave the saved row in place', async () => {
  const before = JSON.stringify(documentSnapshot)
  failRemove = '连接没有删除：本机配置写入失败（EACCES）。原连接仍在。'
  await act(async () => root.render(<AgentSettings />))
  await act(async () => button('QA A', '删除连接')!.click())
  expect(alert()?.textContent).toBe(failRemove)
  expect(row('QA A')).toBeTruthy()
  expect(button('QA B', '使用中')?.disabled).toBe(true)
  expect(JSON.stringify(documentSnapshot)).toBe(before)
  expect(document.body.textContent).not.toContain(secret)

  let release: () => void = () => {}
  holdActivate = new Promise(resolve => { release = resolve })
  const use = button('QA A', '用这条连接')!
  await act(async () => { use.click() })
  expect(use.disabled).toBe(true)
  expect(button('QA A', '删除连接')?.disabled).toBe(true)
  expect(button('QA B', '使用中')?.disabled).toBe(true)
  await act(async () => { release() })
  expect(button('QA A', '使用中')?.disabled).toBe(true)
  expect(button('QA A', '删除连接')?.disabled).toBe(false)
  expect([...document.querySelectorAll('[role="status"]')].some(item => item.textContent?.includes('已改用「QA A」'))).toBe(true)
})

test('saved connection controls use the hover, disabled, and danger button rules', () => {
  const cssPath = [
    join(process.cwd(), 'src/design-ai/design-agent.css'),
    join(process.cwd(), 'frontend/design-client/src/design-ai/design-agent.css'),
  ].find(candidate => existsSync(candidate))
  if (!cssPath) throw new Error('design-agent.css was not found from the test working directory')
  const css = readFileSync(cssPath, 'utf8')
  expect(css).toContain('.agent-connection-action:not(:disabled):hover')
  expect(css).toContain('.agent-connection-action:disabled')
  expect(css).toContain('.agent-connection-action.danger:not(:disabled):hover')
  expect(css).toContain('cursor: not-allowed')
})

test('the image settings section mounts the image AI assistant and keeps the key in the host only', async () => {
  const editor = new Editor(blank('qa-image'))
  const before = JSON.stringify(editor.state.doc)
  const configureCalls: unknown[] = []
  let configured = false
  ;(window as unknown as { coreDesktop: Record<string, unknown> }).coreDesktop = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAgent: (window as unknown as { coreDesktop: { designAgent: unknown } }).coreDesktop.designAgent,
    designAi: {
      async status() { return { status: 'ok' as const, configured, busy: false } },
      async configure(body: unknown) {
        configureCalls.push(body)
        configured = true
        return { status: 'ok' as const, configured: true, busy: false }
      },
      async run() { return { status: 'cancelled' as const } },
      async cancel() { return { status: 'ok' as const } },
    },
  }
  try {
    await act(async () => root.render(<AgentSettings editor={editor} initialSection="image" />))
    expect(document.querySelector('.design-ai-image-panel')).toBeTruthy()
    const input = document.querySelector<HTMLInputElement>('.design-ai-key-row input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'synthetic-image-key')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const connect = [...document.querySelectorAll('button')].find(button => button.textContent === '连接')!
    await act(async () => { connect.click() })
    expect(configureCalls).toEqual([{ apiKey: 'synthetic-image-key' }])
    expect(document.body.textContent).toContain('图片服务已连接')
    expect(input.value).toBe('')
    expect(document.body.textContent).not.toContain('synthetic-image-key')
    expect(JSON.stringify(editor.state.doc)).toBe(before)
  } finally {
    editor.dispose()
  }
})

async function settle() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

test('issue #4489: routing settings allow typing 16000 compaction tokens and append or clear custom secrets', async () => {
  const designAgent = (window as unknown as { coreDesktop: { designAgent: Record<string, unknown> } }).coreDesktop.designAgent
  const configCalls: Array<Record<string, any>> = []
  let secretCount = 1
  let allowlistCount = 1
  const view = () => ({
    autoFallback: true,
    fallbackOrder: [],
    cooldownSecs: 60,
    defaultPermissionMode: 'auto' as const,
    autoCompactTokens: 32_000,
    privacy: {
      enabled: true,
      strictEntropy: false,
      restoreOnReturn: true,
      skipLocalhost: true,
      kindActions: { API_KEY: 'mask', PRIVATE_KEY: 'mask', TOKEN: 'mask', PASSWORD: 'mask', CONNECTION_STRING: 'mask', CUSTOM: 'mask' },
      customSecretCount: secretCount,
      allowlistCount,
    },
    cooldowns: [],
  })
  designAgent.getConfig = async () => ({ status: 'ok' as const, config: view() })
  designAgent.testPrivacy = async (body: { text: string }) => ({ status: 'ok' as const, maskedText: body.text, hits: [], blockedKinds: [] })
  designAgent.setConfig = async (body: Record<string, any>) => {
    configCalls.push(body)
    if (Array.isArray(body.privacy?.customSecrets)) secretCount = body.privacy.customSecrets.filter((item: string) => item.trim()).length
    if (Array.isArray(body.privacy?.appendCustomSecrets)) {
      for (const item of body.privacy.appendCustomSecrets) if (item.trim()) secretCount += 1
    }
    if (Array.isArray(body.privacy?.allowlist)) allowlistCount = body.privacy.allowlist.filter((item: string) => item.trim()).length
    return { status: 'ok' as const, config: { ...view(), autoCompactTokens: body.autoCompactTokens } }
  }
  await act(async () => root.render(<AgentSettings initialSection="routing" />))
  await settle()

  const threshold = document.querySelector<HTMLInputElement>('input[aria-label="上下文自动压缩阈值"]')!
  expect(threshold.value).toBe('32000')
  await act(async () => { setValue(threshold, '1') })
  expect(threshold.value).toBe('1')
  await act(async () => { setValue(threshold, '16000') })
  expect(threshold.value).toBe('16000')

  const secrets = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="自定义敏感词"]')!
  await act(async () => { setValue(secrets, 'INTERNAL-NEW-ONE') })
  const save = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '保存路由与隐私')!
  await act(async () => { save().click() })
  await settle()
  const appended = configCalls.at(-1)!
  expect(appended.autoCompactTokens).toBe(16000)
  expect(appended.privacy.appendCustomSecrets).toEqual(['INTERNAL-NEW-ONE'])
  expect(Object.hasOwn(appended.privacy, 'customSecrets')).toBe(false)
  expect(secrets.value).toBe('')
  expect(secretCount).toBe(2)

  const clear = document.querySelector<HTMLInputElement>('input[aria-label="清空已登记的自定义敏感词"]')!
  await act(async () => { clear.click() })
  await act(async () => { save().click() })
  await settle()
  const cleared = configCalls.at(-1)!
  expect(cleared.privacy.customSecrets).toEqual([])
  expect(secretCount).toBe(0)

  const clearAllowlist = document.querySelector<HTMLInputElement>('input[aria-label="清空已登记的脱敏白名单"]')!
  expect(clearAllowlist).toBeTruthy()
  await act(async () => { clearAllowlist.click() })
  await act(async () => { save().click() })
  await settle()
  expect(configCalls.at(-1)!.privacy.allowlist).toEqual([])
  expect(allowlistCount).toBe(0)
})

test('issue #6014: routing allowlist appends by default and privacy test forwards unsaved form config fail-closed', async () => {
  const designAgent = (window as unknown as { coreDesktop: { designAgent: Record<string, any> } }).coreDesktop.designAgent
  const configCalls: Array<Record<string, any>> = []
  const testCalls: Array<Record<string, any>> = []
  let allowlistCount = 1
  const view = () => ({
    autoFallback: true,
    fallbackOrder: [],
    cooldownSecs: 60,
    defaultPermissionMode: 'auto' as const,
    autoCompactTokens: 32_000,
    privacy: {
      enabled: true,
      strictEntropy: false,
      restoreOnReturn: true,
      skipLocalhost: true,
      kindActions: { API_KEY: 'mask', PRIVATE_KEY: 'mask', TOKEN: 'mask', PASSWORD: 'mask', CONNECTION_STRING: 'mask', CUSTOM: 'mask' },
      customSecretCount: 0,
      allowlistCount,
    },
    cooldowns: [],
  })
  designAgent.getConfig = async () => ({ status: 'ok' as const, config: view() })
  designAgent.testPrivacy = async (body: Record<string, any>) => {
    testCalls.push(body)
    return { status: 'error' as const, code: 'AGENT_CONFIG_CORRUPT', message: 'rust tester unavailable' }
  }
  designAgent.setConfig = async (body: Record<string, any>) => {
    configCalls.push(body)
    if (Array.isArray(body.privacy?.allowlist)) allowlistCount = body.privacy.allowlist.filter((item: string) => item.trim()).length
    if (Array.isArray(body.privacy?.appendAllowlist)) {
      for (const item of body.privacy.appendAllowlist) if (item.trim()) allowlistCount += 1
    }
    return { status: 'ok' as const, config: view() }
  }
  await act(async () => root.render(<AgentSettings initialSection="routing" />))
  await settle()

  const allowlist = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="脱敏白名单"]')!
  await act(async () => { setValue(allowlist, 'allow-new') })
  const save = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '保存路由与隐私')!
  await act(async () => { save().click() })
  await settle()
  const appended = configCalls.at(-1)!
  expect(appended.privacy.appendAllowlist).toEqual(['allow-new'])
  expect(Object.hasOwn(appended.privacy, 'allowlist')).toBe(false)
  expect(allowlistCount).toBe(2)

  const secrets = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="自定义敏感词"]')!
  await act(async () => {
    setValue(allowlist, 'allow-unsaved')
    setValue(secrets, 'secret-unsaved')
  })
  const testBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '测试脱敏效果')!
  await act(async () => { testBtn.click() })
  await settle()
  expect(testCalls).toHaveLength(1)
  expect(testCalls[0].config.allowlist).toEqual(['allow-unsaved'])
  expect(testCalls[0].config.customSecrets).toEqual(['secret-unsaved'])
  expect(testCalls[0].config.enabled).toBe(true)
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('rust tester unavailable')
  expect(document.querySelector('.nomi-privacy-output')).toBeNull()
})

test('issue #6014: probe/models send providerId, single backup key is saved, and backup key field is masked', async () => {
  const designAgent = (window as unknown as { coreDesktop: { designAgent: Record<string, any> } }).coreDesktop.designAgent
  const probeCalls: Array<Record<string, any>> = []
  const modelCalls: Array<Record<string, any>> = []
  const upserts: Array<Record<string, any>> = []
  designAgent.probe = async (body: Record<string, any>) => {
    probeCalls.push(body)
    return { status: 'ok' as const, probe: { ok: true, detail: 'probe ok' } }
  }
  designAgent.models = async (body: Record<string, any>) => {
    modelCalls.push(body)
    return { status: 'ok' as const, models: [{ id: 'gpt-5.4' }] }
  }
  designAgent.upsert = async (body: Record<string, any>) => {
    upserts.push(body)
    return { status: 'ok' as const }
  }
  await act(async () => root.render(<AgentSettings />))
  await settle()

  const preset = document.querySelector<HTMLButtonElement>('button[data-preset-id="openai"]')!
  await act(async () => { preset.click() })
  const probeBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '探测协议')!
  await act(async () => { probeBtn.click() })
  await settle()
  const modelsBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '拉取模型')!
  await act(async () => { modelsBtn.click() })
  await settle()
  expect(probeCalls[0].providerId).toBe('api-openai')
  expect(modelCalls[0].providerId).toBe('api-openai')

  const backup = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="备用密钥池"]')!
  expect((backup.getAttribute('style') || '').toLowerCase()).toContain('text-security')
  await act(async () => { setValue(backup, 'backup-only-secret') })
  const save = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '保存并使用')!
  await act(async () => { save.click() })
  await settle()
  expect(upserts).toHaveLength(1)
  expect(upserts[0].secret).toBe('')
  expect(upserts[0].secrets).toEqual(['backup-only-secret'])
})

test('#4860 save ignores a second click while the first save is still pending', async () => {
  const designAgent = (window as unknown as { coreDesktop: { designAgent: Record<string, any> } }).coreDesktop.designAgent
  let release: () => void = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  let upserts = 0
  designAgent.upsert = async (body: unknown) => {
    upserts += 1
    calls.push({ method: 'upsert', body })
    await gate
    return { status: 'ok' as const }
  }
  await act(async () => root.render(<AgentSettings />))
  const save = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '保存并使用')!
  await act(async () => { save().click(); save().click() })
  expect(upserts).toBe(1)
  expect(save().disabled).toBe(true)
  await act(async () => { release(); await Promise.resolve() })
  await settle()
  expect(save().disabled).toBe(false)
})

test('issue #4489: two different Chinese custom provider names save distinct host-valid ids', async () => {
  await act(async () => root.render(<AgentSettings />))
  await settle()
  const nameInput = () => document.querySelector<HTMLInputElement>('input[aria-label="连接名称"]')!
  const saveButton = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '保存并使用')!
  await act(async () => { setValue(nameInput(), '公司网关') })
  await act(async () => { saveButton().click() })
  await settle()
  await act(async () => { setValue(nameInput(), '个人代理') })
  await act(async () => { saveButton().click() })
  await settle()
  const upserts = calls.filter(call => call.method === 'upsert').map(call => call.body as { id: string; name: string })
  expect(upserts).toHaveLength(2)
  expect(upserts[0].name).toBe('公司网关')
  expect(upserts[1].name).toBe('个人代理')
  expect(upserts[0].id).not.toBe(upserts[1].id)
  for (const row of upserts) {
    expect(row.id).toMatch(/^[a-z0-9_-]{1,64}$/)
    expect(row.id.startsWith('api-')).toBe(true)
  }
})
