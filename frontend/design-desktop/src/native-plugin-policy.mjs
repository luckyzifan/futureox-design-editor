import path from 'node:path'
import { allowedPatterns } from './plugin-ui-network.mjs'

const TOP_LEVEL_KEYS = new Set(['version', 'plugins'])
const PLUGIN_KEYS = new Set(['enabled', 'platforms'])
const PLATFORM_KEYS = new Set(['sha256', 'permissions', 'networkDomains', 'timeoutMs', 'maxOutputBytes', 'signature', 'sandbox'])
const SIGNATURE_KEYS = new Set(['algorithm', 'publicKeySpkiBase64', 'signatureBase64'])
const SANDBOX_KEYS = new Set(['command'])
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

// Manifest and policy must agree on one exact HTTPS origin. Reject patterns
// with paths or wildcards even when the shared UI network parser accepts them.
export function validNativeDomains(domains) {
  if (!Array.isArray(domains) || domains.length > 40) return false
  for (const value of domains) {
    if (typeof value !== 'string' || value.length > 200 || value !== value.trim() ||
        !/^(?:https:\/\/)?[a-z0-9.-]+(?::443)?\/?$/i.test(value)) return false
    const [rule] = allowedPatterns([value])
    if (!rule || rule.subdomains || rule.pathPrefix ||
        rule.host.split('.').some(label => label.length > 63 || label.startsWith('-') || label.endsWith('-'))) return false
    try {
      // URL parsing canonicalizes non-decimal and abbreviated IPv4 names.
      if (new URL('https://' + rule.host).hostname !== rule.host) return false
    } catch { return false }
  }
  return true
}

function canonicalBase64(text) {
  return typeof text === 'string' && text.length > 0 && text.length <= 4096 &&
    Buffer.from(text, 'base64').toString('base64') === text
}

function invalidPolicy() {
  return Object.assign(new Error('Native plugin host policy is invalid'), { code: 'NATIVE_POLICY_DENIED' })
}

function plainRecord(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function assertPlainRecord(value) {
  if (!plainRecord(value)) throw invalidPolicy()
}

function assertKnownKeys(value, allowed) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw invalidPolicy()
  }
}

function assertStringArray(value, { max, maxItemLength, allowed }) {
  if (!Array.isArray(value) || value.length > max) throw invalidPolicy()
  for (const item of value) {
    if (typeof item !== 'string' || item.length > maxItemLength || CONTROL_CHARS.test(item)) throw invalidPolicy()
    if (!allowed.has(item)) throw invalidPolicy()
  }
}

/**
 * Strict fail-closed schema validation for the host-owned native plugin policy.
 * Unknown or misspelled keys (for example "Signature" instead of "signature")
 * reject the entire file so a typo can never silently disable signature checks.
 */
export function validateNativePluginPolicy(policy, {
  permissions = [],
  platforms = [],
  maxTimeoutMs = 30_000,
  maxOutputBytes = 1024 * 1024,
} = {}) {
  assertPlainRecord(policy)
  assertKnownKeys(policy, TOP_LEVEL_KEYS)
  if (policy.version !== 1) throw invalidPolicy()
  assertPlainRecord(policy.plugins)
  const permissionSet = new Set(permissions)
  const platformSet = new Set(platforms)
  for (const [id, plugin] of Object.entries(policy.plugins)) {
    if (!ID_PATTERN.test(id) || RESERVED_KEYS.has(id)) throw invalidPolicy()
    assertPlainRecord(plugin)
    assertKnownKeys(plugin, PLUGIN_KEYS)
    if (typeof plugin.enabled !== 'boolean') throw invalidPolicy()
    assertPlainRecord(plugin.platforms)
    for (const [platformKey, entry] of Object.entries(plugin.platforms)) {
      if (!platformSet.has(platformKey)) throw invalidPolicy()
      assertPlainRecord(entry)
      assertKnownKeys(entry, PLATFORM_KEYS)
      if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(entry.sha256)) throw invalidPolicy()
      if (entry.permissions !== undefined) {
        assertStringArray(entry.permissions, { max: 16, maxItemLength: 64, allowed: permissionSet })
      }
      if (entry.networkDomains !== undefined) {
        if (!validNativeDomains(entry.networkDomains)) throw invalidPolicy()
      }
      if (entry.timeoutMs !== undefined) {
        if (!Number.isInteger(entry.timeoutMs) || entry.timeoutMs < 100 || entry.timeoutMs > maxTimeoutMs) throw invalidPolicy()
      }
      if (entry.maxOutputBytes !== undefined) {
        if (!Number.isInteger(entry.maxOutputBytes) || entry.maxOutputBytes < 256 || entry.maxOutputBytes > maxOutputBytes) throw invalidPolicy()
      }
      if (entry.signature !== undefined) {
        assertPlainRecord(entry.signature)
        assertKnownKeys(entry.signature, SIGNATURE_KEYS)
        if (entry.signature.algorithm !== 'ed25519' ||
            !canonicalBase64(entry.signature.publicKeySpkiBase64) ||
            !canonicalBase64(entry.signature.signatureBase64)) {
          throw invalidPolicy()
        }
      }
      if (entry.sandbox !== undefined && entry.sandbox !== 'none') {
        assertPlainRecord(entry.sandbox)
        assertKnownKeys(entry.sandbox, SANDBOX_KEYS)
        const command = entry.sandbox.command
        if (!Array.isArray(command) || command.length < 1 || command.length > 32 ||
            command.some(item => typeof item !== 'string' || !item || item.length > 4000 || CONTROL_CHARS.test(item)) ||
            !path.isAbsolute(command[0]) || command[0].split(/[\\/]/).includes('..')) {
          throw invalidPolicy()
        }
      }
    }
  }
  return policy
}
