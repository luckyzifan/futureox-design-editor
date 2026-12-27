/**
 * Host-policy-gated local speech-to-text prompting (#5868).
 *
 * The host owns admission through `speechToText.status()`. The renderer never
 * enables dictation on its own, never auto-starts the microphone, and never
 * falls back to a remote speech service when the local recognizer is absent.
 */
import type { DesktopBridge, DesktopResult, LocalSpeechToTextStatus } from '../desktop'
import { truncateText } from './text-bounds'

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

const POLICY_REASON_COPY: Readonly<Record<'zh-CN' | 'en', Readonly<Record<string, string>>>> = {
  'zh-CN': {
    HOST_POLICY_MISSING: '宿主策略未开启本地语音转文字。',
    HOST_POLICY_DISABLED: '宿主设置中已关闭本地语音转文字。',
    NO_LOCAL_RECOGNIZER: '当前宿主未提供本地听写引擎。',
    HOST_POLICY_ENGINE: '宿主语音引擎不在本地允许列表内。',
    HOST_POLICY_UNAVAILABLE: '无法读取宿主本地语音策略。',
    HOST_POLICY_DENIED: '宿主拒绝了本地语音转文字请求。',
    HOST_POLICY_ERROR: '宿主本地语音策略不可用。',
  },
  en: {
    HOST_POLICY_MISSING: 'Local speech-to-text is disabled by host policy.',
    HOST_POLICY_DISABLED: 'Local speech-to-text is turned off in host settings.',
    NO_LOCAL_RECOGNIZER: 'No local dictation engine is available in this host.',
    HOST_POLICY_ENGINE: 'The host speech engine is not supported locally.',
    HOST_POLICY_UNAVAILABLE: 'Host local speech policy is unavailable.',
    HOST_POLICY_DENIED: 'Local speech-to-text was denied by the host.',
    HOST_POLICY_ERROR: 'Host local speech policy returned an error.',
  },
}

const SPEECH_FALLBACK_COPY: Readonly<Record<'zh-CN' | 'en', {
  unavailable: string
  closed: string
  running: string
  stopped: string
  startFailed: string
}>> = {
  'zh-CN': {
    unavailable: '本地语音转文字当前不可用。',
    closed: '语音输入已关闭。',
    running: '语音输入已在进行中。',
    stopped: '语音输入已停止。',
    startFailed: '无法启动本地语音听写。',
  },
  en: {
    unavailable: 'Local speech-to-text is unavailable.',
    closed: 'Dictation is closed.',
    running: 'Dictation is already running.',
    stopped: 'Dictation was stopped.',
    startFailed: 'Local dictation could not start.',
  },
}

export function localSpeechPolicyMessage(policy: LocalSpeechPolicy, locale: 'zh-CN' | 'en'): string {
  const table = POLICY_REASON_COPY[locale] ?? POLICY_REASON_COPY['zh-CN']
  if (policy.reason && Object.hasOwn(table, policy.reason)) return table[policy.reason]
  return (SPEECH_FALLBACK_COPY[locale] ?? SPEECH_FALLBACK_COPY['zh-CN']).unavailable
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
    void failure
    return {
      enabled: false,
      available: false,
      engine: 'system-dictation',
      reason: 'HOST_POLICY_UNAVAILABLE',
    }
  }
  if (result.status !== 'ok') {
    return {
      enabled: false,
      available: false,
      engine: 'system-dictation',
      reason: result.status === 'cancelled' ? 'HOST_POLICY_DENIED' : 'HOST_POLICY_ERROR',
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
  if (!current) return truncateText(clean, 4000)
  const separator = /[\s\n]$/.test(current) ? '' : ' '
  return truncateText(`${current}${separator}${clean}`, 4000)
}

const IGNORABLE_REVISION_CHAR = /[\p{P}\p{Z}\s]/u

function finalTranscriptDelta(previous: string, current: string): string {
  const prev = previous.trim()
  const next = current.trim()
  if (!next || next === prev) return ''
  if (!prev) return next
  if (next.startsWith(prev)) return next.slice(prev.length).trim()
  const prevChars = Array.from(prev)
  const nextChars = Array.from(next)
  let p = 0
  let n = 0
  while (p < prevChars.length && n < nextChars.length) {
    if (IGNORABLE_REVISION_CHAR.test(prevChars[p])) { p += 1; continue }
    if (IGNORABLE_REVISION_CHAR.test(nextChars[n])) { n += 1; continue }
    if (prevChars[p].toLocaleLowerCase() !== nextChars[n].toLocaleLowerCase()) return next
    p += 1
    n += 1
  }
  while (p < prevChars.length && IGNORABLE_REVISION_CHAR.test(prevChars[p])) p += 1
  if (p < prevChars.length) return ''
  while (n < nextChars.length && IGNORABLE_REVISION_CHAR.test(nextChars[n])) n += 1
  return nextChars.slice(n).join('').trim()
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
  const copy = SPEECH_FALLBACK_COPY[options.locale] ?? SPEECH_FALLBACK_COPY['zh-CN']
  let recognizer: SpeechRecognitionLike | null = null
  let listening = false
  let starting = false
  let startToken = 0
  let disposed = false
  let deliveredByIndex = new Map<number, string>()

  const emitError = (message: string) => {
    options.onError?.(message)
  }

  const setListening = (next: boolean) => {
    if (listening === next) return
    listening = next
    options.onStateChange?.(next)
  }

  const teardownRecognizer = (active: SpeechRecognitionLike | null) => {
    if (!active) return
    try {
      if (typeof active.abort === 'function') active.abort()
      else active.stop()
    } catch (error) {
      void error
    }
  }

  async function start(): Promise<{ ok: boolean; error?: string }> {
    if (disposed) return { ok: false, error: copy.closed }
    if (listening || starting) return { ok: false, error: copy.running }
    starting = true
    const token = ++startToken
    try {
      const policy = await resolveLocalSpeechPolicy(
        options.desktop,
        Boolean(options.createRecognizer) || Boolean(localSpeechRecognitionConstructor()),
      )
      if (disposed || token !== startToken) {
        return { ok: false, error: disposed ? copy.closed : copy.stopped }
      }
      if (!policy.enabled || !policy.available) {
        const message = localSpeechPolicyMessage(policy, options.locale)
        emitError(message)
        return { ok: false, error: message }
      }
      const ctor = localSpeechRecognitionConstructor()
      const next = options.createRecognizer
        ? options.createRecognizer()
        : ctor
          ? new ctor()
          : null
      if (!next) {
        const policyWithoutEngine: LocalSpeechPolicy = { ...policy, available: false, reason: 'NO_LOCAL_RECOGNIZER' }
        const message = localSpeechPolicyMessage(policyWithoutEngine, options.locale)
        emitError(message)
        return { ok: false, error: message }
      }
      if (disposed || token !== startToken) {
        teardownRecognizer(next)
        return { ok: false, error: disposed ? copy.closed : copy.stopped }
      }
      recognizer = next
      deliveredByIndex = new Map()
      next.lang = en ? 'en-US' : 'zh-CN'
      next.continuous = false
      next.interimResults = true
      next.maxAlternatives = 1
      next.processLocally = true
      next.onresult = event => {
        if (recognizer !== next || disposed) return
        const results = event.results
        if (!results) return
        const startIndex = typeof event.resultIndex === 'number' && Number.isInteger(event.resultIndex) && event.resultIndex >= 0
          ? event.resultIndex
          : 0
        const finalDeltas: string[] = []
        const interimParts: string[] = []
        for (let index = 0; index < results.length; index += 1) {
          const result = results[index]
          if (!result) continue
          const alternative = result[0] ?? result
          const transcript = alternative && 'transcript' in alternative && typeof alternative.transcript === 'string' ? alternative.transcript : ''
          if (!transcript) continue
          if (result.isFinal) {
            if (index < startIndex) continue
            const prev = deliveredByIndex.get(index) ?? ''
            const delta = finalTranscriptDelta(prev, transcript)
            deliveredByIndex.set(index, transcript.trim())
            if (delta) finalDeltas.push(delta)
          } else {
            interimParts.push(transcript)
          }
        }
        if (finalDeltas.length) {
          const joined = finalDeltas.join(' ').trim()
          if (joined) options.onTranscript?.(joined)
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
        if (disposed || token !== startToken) {
          if (recognizer === next) recognizer = null
          teardownRecognizer(next)
          setListening(false)
          return { ok: false, error: disposed ? copy.closed : copy.stopped }
        }
        if (recognizer === next) setListening(true)
        return { ok: true }
      } catch (failure) {
        void failure
        if (recognizer === next) recognizer = null
        emitError(copy.startFailed)
        setListening(false)
        return { ok: false, error: copy.startFailed }
      }
    } finally {
      if (token === startToken) starting = false
    }
  }

  function stop() {
    startToken += 1
    starting = false
    const active = recognizer
    if (!active) {
      setListening(false)
      return
    }
    try {
      active.stop()
    } catch (error) {
      void error
      teardownRecognizer(active)
      recognizer = null
      setListening(false)
    }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    startToken += 1
    starting = false
    const active = recognizer
    recognizer = null
    teardownRecognizer(active)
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
