import { afterEach, expect, test, vi } from 'vitest'
import { getGatewayConfig, saveGatewayConfig, testPrivacyRedaction } from './local-ai-store'

const cleanups: (() => void)[] = []
afterEach(() => { cleanups.splice(0).forEach(fn => fn()); vi.unstubAllGlobals() })

function webStorage() {
  const values = new Map<string, string>()
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, String(value)) },
    },
    dispatchEvent() {},
  })
  return values
}

function update(privacy: Partial<{ customSecrets: string[]; allowlist: string[]; strictEntropy: boolean }>) {
  return {
    autoFallback: true, fallbackOrder: [], cooldownSecs: 60, defaultPermissionMode: 'auto' as const, autoCompactTokens: 32_000,
    privacy: {
      enabled: true, strictEntropy: false, restoreOnReturn: true, skipLocalhost: true,
      kindActions: { API_KEY: 'mask' as const, PRIVATE_KEY: 'mask' as const, TOKEN: 'mask' as const, PASSWORD: 'mask' as const, CONNECTION_STRING: 'mask' as const, CUSTOM: 'mask' as const },
      ...privacy,
    },
  }
}

test('the web privacy tester masks password assignments and custom secrets', async () => {
  webStorage()
  const password = await testPrivacyRedaction('password=SuperSecret999', null)
  expect(password.hits.some(hit => hit.kind === 'PASSWORD')).toBe(true)
  expect(password.maskedText).not.toContain('SuperSecret999')
  const custom = await testPrivacyRedaction('token INTERNAL-ACME-42', null, ['INTERNAL-ACME-42'])
  expect(custom.hits.some(hit => hit.kind === 'CUSTOM')).toBe(true)
  expect(custom.maskedText).not.toContain('INTERNAL-ACME-42')
})

test('the desktop tester forwards transient custom secrets instead of dropping them', async () => {
  webStorage()
  const testPrivacy = vi.fn(async (body: { text: string; config?: { customSecrets?: string[] } }) => ({
    status: 'ok' as const,
    maskedText: body.config?.customSecrets?.length ? 'MASKED' : body.text,
    hits: body.config?.customSecrets?.length ? [{ kind: 'CUSTOM', prefix: 'INTE', length: 17, placeholder: 'MASKED', action: 'mask' }] : [],
    blockedKinds: [],
  }))
  const desktop = { version: 1 as const, designAgent: { testPrivacy } } as never
  const result = await testPrivacyRedaction('token INTERNAL-ACME-42', desktop, ['INTERNAL-ACME-42'])
  expect(testPrivacy).toHaveBeenCalledTimes(1)
  expect(testPrivacy.mock.calls[0][0].config?.customSecrets).toEqual(['INTERNAL-ACME-42'])
  expect(result.maskedText).toBe('MASKED')
})

test('saving unrelated gateway fields keeps the stored secret and allowlist counts', async () => {
  webStorage()
  const first = await saveGatewayConfig(update({ customSecrets: ['INTERNAL-ACME-42'], allowlist: ['public.example'] }), null)
  expect(first.ok).toBe(true)
  expect((await getGatewayConfig(null)).privacy.customSecretCount).toBe(1)
  const second = await saveGatewayConfig({ ...update({}), autoFallback: false }, null)
  expect(second.ok).toBe(true)
  const config = await getGatewayConfig(null)
  expect(config.privacy.customSecretCount).toBe(1)
  expect(config.privacy.allowlistCount).toBe(1)
  // A later detection still sees the retained secret.
  const detected = await testPrivacyRedaction('secret INTERNAL-ACME-42', null)
  expect(detected.hits.some(hit => hit.kind === 'CUSTOM')).toBe(true)
})

test('issue #4489: appending custom secrets keeps existing entries and explicit empty clears them', async () => {
  webStorage()
  const added = await saveGatewayConfig(update({ customSecrets: ['INTERNAL-OLD-0001'], allowlist: ['public.example'] }), null)
  expect(added.ok).toBe(true)
  const appended = await saveGatewayConfig({
    ...update({}),
    privacy: { ...update({}).privacy, appendCustomSecrets: ['INTERNAL-NEW-0002'], allowlist: ['public.example'] },
  }, null)
  expect(appended.ok).toBe(true)
  const afterAppend = await getGatewayConfig(null)
  expect(afterAppend.privacy.customSecretCount).toBe(2)
  const maskedOld = await testPrivacyRedaction('old INTERNAL-OLD-0001 new INTERNAL-NEW-0002', null)
  expect(maskedOld.hits.filter(hit => hit.kind === 'CUSTOM')).toHaveLength(2)
  const cleared = await saveGatewayConfig({
    ...update({}),
    privacy: { ...update({}).privacy, customSecrets: [] },
  }, null)
  expect(cleared.ok).toBe(true)
  expect((await getGatewayConfig(null)).privacy.customSecretCount).toBe(0)
})

test('issue #4489: the web tester keeps stored custom secrets when testing transient extras', async () => {
  webStorage()
  await saveGatewayConfig(update({ customSecrets: ['INTERNAL-STORED-01'], allowlist: ['public.example'] }), null)
  const result = await testPrivacyRedaction('stored INTERNAL-STORED-01 extra INTERNAL-TYPED-02', null, ['INTERNAL-TYPED-02'])
  expect(result.hits.filter(hit => hit.kind === 'CUSTOM')).toHaveLength(2)
  expect(result.maskedText).not.toContain('INTERNAL-STORED-01')
  expect(result.maskedText).not.toContain('INTERNAL-TYPED-02')
})

test('issue #6014: appending allowlist entries preserves existing ones and only explicit empty clears', async () => {
  webStorage()
  const first = await saveGatewayConfig(update({ allowlist: ['sk-proj-keepAAAA111111111111111111'] }), null)
  expect(first.ok).toBe(true)
  const appended = await saveGatewayConfig({
    ...update({}),
    privacy: { ...update({}).privacy, appendAllowlist: ['sk-proj-keepBBBB222222222222222222'] },
  }, null)
  expect(appended.ok).toBe(true)
  expect((await getGatewayConfig(null)).privacy.allowlistCount).toBe(2)
  const tested = await testPrivacyRedaction(
    'allow sk-proj-keepAAAA111111111111111111 and sk-proj-keepBBBB222222222222222222 mask sk-proj-maskCCCC333333333333333333',
    null,
  )
  expect(tested.maskedText).toContain('sk-proj-keepAAAA111111111111111111')
  expect(tested.maskedText).toContain('sk-proj-keepBBBB222222222222222222')
  expect(tested.maskedText).not.toContain('sk-proj-maskCCCC333333333333333333')
  const cleared = await saveGatewayConfig({
    ...update({}),
    privacy: { ...update({}).privacy, allowlist: [] },
  }, null)
  expect(cleared.ok).toBe(true)
  expect((await getGatewayConfig(null)).privacy.allowlistCount).toBe(0)
})

test('issue #6014: desktop tester forwards unsaved allowlist and form policy', async () => {
  webStorage()
  const testPrivacy = vi.fn(async (_body: { text: string; config?: Record<string, unknown> }) => ({
    status: 'ok' as const,
    maskedText: 'MASKED',
    hits: [],
    blockedKinds: [],
  }))
  const desktop = { version: 1 as const, designAgent: { testPrivacy } } as never
  const result = await testPrivacyRedaction('token INTERNAL-ACME-42', desktop, ['INTERNAL-ACME-42'], {
    enabled: true,
    strictEntropy: true,
    restoreOnReturn: false,
    skipLocalhost: false,
    kindActions: { CUSTOM: 'block' },
    allowlist: ['allow-form-entry'],
  })
  expect(result.maskedText).toBe('MASKED')
  expect(testPrivacy).toHaveBeenCalledTimes(1)
  expect(testPrivacy.mock.calls[0][0].config).toMatchObject({
    enabled: true,
    strictEntropy: true,
    restoreOnReturn: false,
    skipLocalhost: false,
    kindActions: { CUSTOM: 'block' },
    customSecrets: ['INTERNAL-ACME-42'],
    allowlist: ['allow-form-entry'],
  })
})

test('issue #6014: desktop privacy tester failure stays fail-closed instead of falling back to JS regex', async () => {
  webStorage()
  const testPrivacy = vi.fn(async () => ({
    status: 'error' as const,
    code: 'AGENT_CONFIG_CORRUPT',
    message: '本机隐私配置已损坏，已保留原文件与备份，没有继续修改。',
  }))
  const desktop = { version: 1 as const, designAgent: { testPrivacy } } as never
  await expect(testPrivacyRedaction(
    'key sk-proj-abcdefghijklmnop123456',
    desktop,
    [],
    { allowlist: ['sk-proj-abcdefghijklmnop123456'] },
  )).rejects.toMatchObject({ message: '本机隐私配置已损坏，已保留原文件与备份，没有继续修改。' })
  expect(testPrivacy).toHaveBeenCalledTimes(1)
})
