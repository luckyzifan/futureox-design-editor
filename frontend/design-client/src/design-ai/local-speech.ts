/**
 * Host-policy-gated local speech-to-text prompting (#5868).
 *
 * The host owns admission through `speechToText.status()`. The renderer never
 * enables dictation on its own, never auto-starts the microphone, and never
 * falls back to a remote speech service when the local recognizer is absent.
 */
import type { DesktopBridge, DesktopResult, LocalSpeechToTextStatus } from '../desktop'

export type LocalSpeechPolicy = {
  enabled: boolean
  available: boolean
  engine: string
  reason?: string
  error?: string
}

export const DISABLED_LOCAL_SPEECH_POLICY: LocalSpeechPolicy = Object.freeze({
  enabled: false,
  available: false,
  engine: 'system-dictation',
  reason: 'HOST_POLICY_MISSING',
})

export type SpeechRecognitionResultLike = {
  readonly isFinal?: boolean
  readonly 0?: { readonly transcript?: string }
  readonly length?: number
}

export type SpeechRecognitionEventLike = {
  readonly resultIndex?: number
  readonly results?: ArrayLike<SpeechRecognitionResultLike>
}

export type SpeechRecognitionErrorEventLike = {
  readonly error?: string
  readonly message?: string
}

export interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  /** Chromium on-device recognition flag; set when the host grants dictation. */
  processLocally?: boolean
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort?(): void
}

export type SpeechRecognitionConstructor = new () => SpeechRecognitionLike

export function localSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null
  const scope = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor
    webkitSpeechRecognition?: SpeechRecognitionConstructor
  }
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null
}

export function localSpeechPolicyMessage(policy: LocalSpeechPolicy, locale: 'zh-CN' | 'en'): string {
  const en = locale === 'en'
  if (policy.reason === 'HOST_POLICY_MISSING') {
    return en ? 'Local speech-to-text is disabled by host policy.' : '宿主策略未开启本地语音转文字。'
  }
  if (policy.reason === 'HOST_POLICY_DISABLED') {
    return en ? 'Local speech-to-text is turned off in host settings.' : '宿主设置中已关闭本地语音转文字。'
  }
  if (policy.reason === 'NO_LOCAL_RECOGNIZER') {
    return en ? 'No local dictation engine is available in this host.' : '当前宿主未提供本地听写引擎。'
  }
  if (policy.reason === 'HOST_POLICY_ENGINE') {
    return en ? 'The host speech engine is not supported locally.' : '宿主语音引擎不在本地允许列表内。'
  }
  if (policy.error) return policy.error
  return en ? 'Local speech-to-text is unavailable.' : '本地语音转文字当前不可用。'
}

export async function resolveLocalSpeechPolicy(
  desktop?: DesktopBridge | null,
  recognizerAvailable?: boolean,
): Promise<LocalSpeechPolicy> {
  const bridge = desktop?.speechToText
  if (!bridge || typeof bridge.status !== 'function') return { ...DISABLED_LOCAL_SPEECH_POLICY }
  let result: DesktopResult<LocalSpeechToTextStatus>
  try {
    result = await bridge.status()
  } catch (failure) {
    return {
      enabled: false,
      available: false,
      engine: 'system-dictation',
      reason: 'HOST_POLICY_UNAVAILABLE',
      error: failure instanceof Error ? failure.message : undefined,
    }
  }
  if (result.status !== 'ok') {
    return {
      enabled: false,
      available: false,
      engine: 'system-dictation',
      reason: result.status === 'cancelled' ? 'HOST_POLICY_DENIED' : 'HOST_POLICY_ERROR',
      ...(result.status === 'error' && result.message ? { error: result.message } : {}),
    }
  }
  const engine = typeof result.engine === 'string' && result.engine.trim() ? result.engine.trim() : 'system-dictation'
  if (engine !== 'system-dictation' && engine !== 'web-speech') {
    return { enabled: false, available: false, engine, reason: 'HOST_POLICY_ENGINE' }
  }
  const enabled = result.enabled === true
  const hostAvailable = result.available === true
  if (!enabled || !hostAvailable) {
    return {
      enabled,
      available: false,
      engine,
      reason: typeof result.reason === 'string' && result.reason ? result.reason : 'HOST_POLICY_DISABLED',
    }
  }
  if (recognizerAvailable === false) {
    return { enabled: true, available: false, engine, reason: 'NO_LOCAL_RECOGNIZER' }
  }
  return { enabled: true, available: true, engine }
}

export function appendSpeechTranscript(current: string, transcript: string): string {
  const clean = transcript.replace(/\s+/g, ' ').trim()
  if (!clean) return current
  if (!current) return clean.slice(0, 4000)
  const separator = /[\s\n]$/.test(current) ? '' : ' '
  return `${current}${separator}${clean}`.slice(0, 4000)
}

function recognitionErrorMessage(code: string | undefined, locale: 'zh-CN' | 'en'): string {
  const en = locale === 'en'
  if (code === 'not-allowed' || code === 'service-not-allowed') {
    return en ? 'Microphone permission was denied by the host or system.' : '宿主或系统拒绝了麦克风权限。'
  }
  if (code === 'no-speech') return en ? 'No speech was detected.' : '没有检测到语音。'
  if (code === 'audio-capture') return en ? 'No local microphone is available.' : '未找到可用的本地麦克风。'
  if (code === 'network') {
    return en ? 'The system recognizer requested a network service; local-only dictation was stopped.' : '系统听写尝试联网，已按纯本地策略停止。'
  }
  if (code === 'aborted') return en ? 'Dictation was stopped.' : '语音输入已停止。'
  return en ? `Local dictation failed${code ? ` (${code})` : ''}.` : `本地语音听写失败${code ? `（${code}）` : ''}。`
}

export type LocalSpeechControllerOptions = {
  desktop?: DesktopBridge | null
  locale: 'zh-CN' | 'en'
  onTranscript?: (text: string) => void
  onInterim?: (text: string) => void
  onStateChange?: (listening: boolean) => void
  onError?: (message: string) => void
  createRecognizer?: () => SpeechRecognitionLike | null
}

export function createLocalSpeechController(options: LocalSpeechControllerOptions) {
  const en = options.locale === 'en'
  let recognizer: SpeechRecognitionLike | null = null
  let listening = false
  let disposed = false
  let deliveredFinal = ''

  const emitError = (message: string) => {
    options.onError?.(message)
  }

  const setListening = (next: boolean) => {
    if (listening === next) return
    listening = next
    options.onStateChange?.(next)
  }

  async function start(): Promise<{ ok: boolean; error?: string }> {
    if (disposed) return { ok: false, error: en ? 'Dictation is closed.' : '语音输入已关闭。' }
    if (listening) return { ok: false, error: en ? 'Dictation is already running.' : '语音输入已在进行中。' }
    const policy = await resolveLocalSpeechPolicy(options.desktop, Boolean(options.createRecognizer) || Boolean(localSpeechRecognitionConstructor()))
    if (!policy.enabled || !policy.available) {
      const message = localSpeechPolicyMessage(policy, options.locale)
      emitError(message)
      return { ok: false, error: message }
    }
    const next = options.createRecognizer
      ? options.createRecognizer()
      : localSpeechRecognitionConstructor()
        ? new (localSpeechRecognitionConstructor() as SpeechRecognitionConstructor)()
        : null
    if (!next) {
      const policyWithoutEngine: LocalSpeechPolicy = { ...policy, available: false, reason: 'NO_LOCAL_RECOGNIZER' }
      const message = localSpeechPolicyMessage(policyWithoutEngine, options.locale)
      emitError(message)
      return { ok: false, error: message }
    }
    recognizer = next
    deliveredFinal = ''
    next.lang = en ? 'en-US' : 'zh-CN'
    next.continuous = false
    next.interimResults = true
    next.maxAlternatives = 1
    next.processLocally = true
    next.onresult = event => {
      if (recognizer !== next || disposed) return
      const results = event.results
      if (!results) return
      const finalParts: string[] = []
      const interimParts: string[] = []
      for (let index = 0; index < results.length; index += 1) {
        const result = results[index]
        if (!result) continue
        const alternative = result[0] ?? result
        const transcript = alternative && 'transcript' in alternative && typeof alternative.transcript === 'string' ? alternative.transcript : ''
        if (!transcript) continue
        if (result.isFinal) finalParts.push(transcript)
        else interimParts.push(transcript)
      }
      const finalText = finalParts.join(' ').trim()
      if (finalText && finalText.length > deliveredFinal.length && finalText.startsWith(deliveredFinal)) {
        const delta = finalText.slice(deliveredFinal.length).trim()
        deliveredFinal = finalText
        if (delta) options.onTranscript?.(delta)
      }
      options.onInterim?.(interimParts.join(' ').trim())
    }
    next.onerror = event => {
      if (recognizer !== next || disposed) return
      const message = recognitionErrorMessage(event?.error, options.locale)
      emitError(message)
      options.onInterim?.('')
      setListening(false)
    }
    next.onend = () => {
      if (recognizer !== next) return
      recognizer = null
      options.onInterim?.('')
      setListening(false)
    }
    try {
      next.start()
      setListening(true)
      return { ok: true }
    } catch (failure) {
      recognizer = null
      const message = failure instanceof Error ? failure.message : (en ? 'Local dictation could not start.' : '无法启动本地语音听写。')
      emitError(message)
      setListening(false)
      return { ok: false, error: message }
    }
  }

  function stop() {
    const active = recognizer
    if (!active) {
      setListening(false)
      return
    }
    try {
      active.stop()
    } catch (error) {
      void error
      active.abort?.()
      recognizer = null
      setListening(false)
    }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    const active = recognizer
    recognizer = null
    try {
      active?.abort?.()
      active?.stop()
    } catch (error) {
      void error
    }
    setListening(false)
  }

  return {
    start,
    stop,
    dispose,
    isListening: () => listening,
    isDisposed: () => disposed,
  }
}
