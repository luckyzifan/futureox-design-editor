// Host-owned permission policy for local speech-to-text prompting (#5868).
// The renderer may only read this policy; it can never enable dictation or
// widen the engine itself. Missing policy files stay disabled (fail closed).
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'

const ENGINES = new Set(['system-dictation', 'web-speech'])
const MAX_POLICY_BYTES = 8 * 1024

function fail(code, message) {
  return { status: 'error', code, message }
}

function disabled(reason) {
  return { status: 'ok', enabled: false, available: false, engine: 'system-dictation', reason }
}

export function parseSpeechPolicyText(raw) {
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return fail('SPEECH_POLICY_CORRUPT', '本地语音策略文件已损坏，已按关闭处理。')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return fail('SPEECH_POLICY_CORRUPT', '本地语音策略文件格式无效，已按关闭处理。')
  }
  const enabled = parsed.enabled === true
  const engine = parsed.engine === undefined ? 'system-dictation' : parsed.engine
  if (!ENGINES.has(engine)) {
    return fail('SPEECH_POLICY_ENGINE', '本地语音引擎不在宿主允许列表内。')
  }
  if (!enabled) return disabled('HOST_POLICY_DISABLED')
  return { status: 'ok', enabled: true, available: true, engine }
}

export function createSpeechToTextHost({ policyPath } = {}) {
  const pathOf = () => (typeof policyPath === 'function' ? policyPath() : policyPath)
  async function status() {
    const file = pathOf()
    if (!file) return disabled('HOST_POLICY_MISSING')
    let raw = ''
    try {
      const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
      try {
        const info = await handle.stat()
        if (!info.isFile()) return fail('SPEECH_POLICY_READ', '本地语音策略读取失败，已按关闭处理。')
        if (info.size > MAX_POLICY_BYTES) return fail('SPEECH_POLICY_TOO_LARGE', '本地语音策略文件超过大小上限。')
        const bytes = Buffer.alloc(MAX_POLICY_BYTES + 1)
        let size = 0
        while (size < bytes.length) {
          const { bytesRead } = await handle.read(bytes, size, bytes.length - size, size)
          if (!bytesRead) break
          size += bytesRead
        }
        if (size > MAX_POLICY_BYTES) return fail('SPEECH_POLICY_TOO_LARGE', '本地语音策略文件超过大小上限。')
        raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))
      } finally {
        await handle.close()
      }
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return disabled('HOST_POLICY_DISABLED')
      return fail('SPEECH_POLICY_READ', '本地语音策略读取失败，已按关闭处理。')
    }
    return parseSpeechPolicyText(raw)
  }
  return { status }
}
