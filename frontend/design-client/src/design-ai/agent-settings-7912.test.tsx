// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { interfacePreference } from '../interface-preference'
import { AgentSettings } from './AgentSettings'

let root: Root
let mount: HTMLDivElement

function setValue(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

async function settle() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) await act(async () => root.unmount())
  mount?.remove()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
})

test('issue #7912: useSwitch serializes concurrent clicks with pendingRef lock and disables button while pending', async () => {
  let releaseActivate: () => void = () => {}
  const gate = new Promise<void>(resolve => { releaseActivate = resolve })
  const activateCalls: unknown[] = []

  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAgent: {
      async status() {
        return {
          status: 'ok' as const,
          providers: [{ id: 'local', name: 'Local', kind: 'local', model: 'local', base_url: '', active: true, has_secret: false }],
          ccswitch: {
            present: true,
            providers: [{ id: 'p1', name: 'Codex Plan', app_type: 'codex', current: false, kind: 'codex', model: 'gpt', has_secret: true }],
          },
        }
      },
      async activate(body: unknown) {
        activateCalls.push(body)
        await gate
        return { status: 'ok' as const }
      },
      async upsert() { return { status: 'ok' as const } },
      async remove() { return { status: 'ok' as const } },
      async turn() { return { status: 'ok' as const, turn: {} } },
      async cancel() { return { status: 'ok' as const } },
    },
  }

  await act(async () => root.render(<AgentSettings />))
  await settle()

  const ccList = document.querySelector('[aria-label="CC Switch 供应商"]')
  const btn = ccList?.querySelector<HTMLButtonElement>('button')
  expect(btn).toBeTruthy()

  await act(async () => {
    btn?.click()
    btn?.click()
  })
  expect(activateCalls).toHaveLength(1)
  expect(btn?.disabled).toBe(true)

  await act(async () => { releaseActivate(); await Promise.resolve() })
  await settle()
  expect(btn?.disabled).toBe(false)
})

test('issue #7912: save, useLocal, probeCurrent, fetchModelsNow, and useSwitch catch IPC rejections cleanly', async () => {
  interfacePreference.set({ locale: 'en' })
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAgent: {
      async status() {
        return {
          status: 'ok' as const,
          providers: [{ id: 'local', name: 'Local', kind: 'local', model: 'local', base_url: '', active: false, has_secret: false }],
          ccswitch: {
            present: true,
            providers: [{ id: 'p1', name: 'Switch A', app_type: 'codex', current: false, kind: 'codex', model: 'gpt', has_secret: true }],
          },
        }
      },
      async activate() { throw new Error('IPC activate timed out') },
      async upsert() { throw new Error('IPC upsert failed') },
      async probe() { throw new Error('IPC probe failed') },
      async models() { throw new Error('IPC models failed') },
      async remove() { return { status: 'ok' as const } },
      async turn() { return { status: 'ok' as const, turn: {} } },
      async cancel() { return { status: 'ok' as const } },
    },
  }

  await act(async () => root.render(<AgentSettings />))
  await settle()

  const urlInput = document.querySelector<HTMLInputElement>('input[placeholder="https://…/v1"]')
  expect(urlInput).toBeTruthy()
  await act(async () => { if (urlInput) setValue(urlInput, 'https://example.invalid/v1') })

  const findBtn = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('.design-ai-actions button')].find(b => b.textContent?.trim() === text)

  const saveBtn = findBtn('Save and use')
  expect(saveBtn).toBeTruthy()
  await act(async () => { saveBtn?.click() })
  await settle()
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('IPC upsert failed')

  const probeBtn = findBtn('Probe protocol')
  expect(probeBtn).toBeTruthy()
  await act(async () => { probeBtn?.click() })
  await settle()
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('IPC probe failed')

  const modelsBtn = findBtn('Fetch models')
  expect(modelsBtn).toBeTruthy()
  await act(async () => { modelsBtn?.click() })
  await settle()
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('IPC models failed')

  const localBtn = findBtn('Use local mode')
  expect(localBtn).toBeTruthy()
  await act(async () => { localBtn?.click() })
  await settle()
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('IPC activate timed out')

  const ccBtn = [...document.querySelectorAll<HTMLButtonElement>('ul[aria-label] button.agent-connection-action')]
    .find(b => b.closest('details'))
  expect(ccBtn).toBeTruthy()
  await act(async () => { ccBtn?.click() })
  await settle()
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('IPC activate timed out')
})

test('issue #7912: English locale avoids raw Chinese fallback without desktop bridge, and My-API vs My API never collide', async () => {
  interfacePreference.set({ locale: 'en' })
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop

  await act(async () => root.render(<AgentSettings />))
  await settle()
  const noBridgeAlert = document.querySelector('[role="alert"]')?.textContent ?? ''
  expect(noBridgeAlert).toContain('desktop app')
  expect(/[\u4e00-\u9fff]/.test(noBridgeAlert)).toBe(false)

  await act(async () => root.unmount())
  root = createRoot(mount)

  const upserted: Array<{ id: string; name: string }> = []
  const saved: Array<{ id: string; name: string; kind: string; model: string; base_url: string; active: boolean; has_secret: boolean }> = []
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = {
    version: 1,
    renderPolicy: { cpuOnly: true },
    designAgent: {
      async status() { return { status: 'ok' as const, providers: saved.map(item => ({ ...item })) } },
      async upsert(body: { id: string; name: string; kind: string; model: string; base_url: string }) {
        upserted.push({ id: body.id, name: body.name })
        const existing = saved.find(item => item.id === body.id)
        if (existing) existing.name = body.name
        else saved.push({ id: body.id, name: body.name, kind: body.kind, model: body.model, base_url: body.base_url, active: false, has_secret: false })
        return { status: 'ok' as const }
      },
      async activate(body: { id: string }) {
        saved.forEach(item => { item.active = item.id === body.id })
        return { status: 'ok' as const }
      },
      async remove() { return { status: 'ok' as const } },
      async turn() { return { status: 'ok' as const, turn: {} } },
      async cancel() { return { status: 'ok' as const } },
    },
  }

  await act(async () => root.render(<AgentSettings />))
  await settle()

  const nameInput = document.querySelector<HTMLInputElement>('input[value="My API"]')
  expect(nameInput).toBeTruthy()
  const saveBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.classList.contains('primary'))
  expect(saveBtn).toBeTruthy()

  await act(async () => { if (nameInput) setValue(nameInput, 'My-API') })
  await act(async () => { saveBtn?.click() })
  await settle()

  // Same name triggers explicit overwrite notice before saving again.
  expect(document.querySelector('[data-overwrite-provider="api-my-api"]')).toBeTruthy()

  await act(async () => { if (nameInput) setValue(nameInput, 'My API') })
  expect(document.querySelector('[data-overwrite-provider]')).toBeNull()
  await act(async () => { saveBtn?.click() })
  await settle()

  expect(upserted).toHaveLength(2)
  expect(upserted[0].id).toBe('api-my-api')
  expect(upserted[1].id).not.toBe(upserted[0].id)
  expect(upserted[1].id).toMatch(/^api-my-api-[0-9a-f]{16}$/)
})
