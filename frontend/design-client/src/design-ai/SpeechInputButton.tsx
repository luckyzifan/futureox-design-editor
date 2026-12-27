import { useEffect, useRef, useState } from 'react'
import { Mic, MicOff } from 'lucide-react'
import type { DesktopBridge } from '../desktop'
import {
  DISABLED_LOCAL_SPEECH_POLICY,
  createLocalSpeechController,
  localSpeechPolicyMessage,
  resolveLocalSpeechPolicy,
  type LocalSpeechControllerOptions,
  type LocalSpeechPolicy,
} from './local-speech'

/**
 * Composer dictation button. Starts only after an explicit user click and
 * only when the trusted host policy reports local speech-to-text available.
 */
export function SpeechInputButton({
  desktop,
  locale,
  onTranscript,
  createController,
}: {
  desktop?: DesktopBridge | null
  locale: 'zh-CN' | 'en'
  onTranscript: (text: string) => void
  /** Test seam: substitutes a deterministic controller without touching globals. */
  createController?: (options: LocalSpeechControllerOptions) => ReturnType<typeof createLocalSpeechController>
}) {
  const en = locale === 'en'
  const [policy, setPolicy] = useState<LocalSpeechPolicy>(DISABLED_LOCAL_SPEECH_POLICY)
  const [checked, setChecked] = useState(false)
  const [listening, setListening] = useState(false)
  const [interim, setInterim] = useState('')
  const [error, setError] = useState('')
  const controllerRef = useRef<ReturnType<typeof createLocalSpeechController> | null>(null)
  const startingRef = useRef(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      startingRef.current = false
      controllerRef.current?.dispose()
      controllerRef.current = null
    }
  }, [])

  useEffect(() => {
    let live = true
    setChecked(false)
    void resolveLocalSpeechPolicy(desktop).then(next => {
      if (!live) return
      setPolicy(next)
      setChecked(true)
    }).catch(() => {
      if (!live) return
      setPolicy(DISABLED_LOCAL_SPEECH_POLICY)
      setChecked(true)
    })
    return () => { live = false }
  }, [desktop])

  const usable = checked && policy.enabled && policy.available

  const toggle = async () => {
    if (startingRef.current) return
    if (listening) {
      controllerRef.current?.stop()
      return
    }
    if (!usable) {
      setError(localSpeechPolicyMessage(policy, locale))
      return
    }
    startingRef.current = true
    setError('')
    setInterim('')
    controllerRef.current?.dispose()
    controllerRef.current = null
    let controller: ReturnType<typeof createLocalSpeechController> | null = null
    const isActive = () => mounted.current && controller !== null && controllerRef.current === controller
    const options: LocalSpeechControllerOptions = {
      desktop,
      locale,
      onTranscript: text => {
        if (isActive()) onTranscript(text)
      },
      onInterim: text => {
        if (isActive()) setInterim(text)
      },
      onStateChange: next => {
        if (isActive()) setListening(next)
      },
      onError: message => {
        if (isActive()) setError(message)
      },
    }
    controller = createController ? createController(options) : createLocalSpeechController(options)
    controllerRef.current = controller
    try {
      const outcome = await controller.start()
      if (!isActive()) {
        controller.dispose()
        return
      }
      if (!outcome.ok) {
        setListening(false)
        setError(outcome.error || localSpeechPolicyMessage(policy, locale))
      }
    } catch (failure) {
      if (!isActive()) {
        controller.dispose()
        return
      }
      setListening(false)
      setError(failure instanceof Error ? failure.message : localSpeechPolicyMessage(policy, locale))
    } finally {
      if (controllerRef.current === controller || !mounted.current) {
        startingRef.current = false
      }
    }
  }

  const reason = !checked
    ? (en ? 'Checking local dictation policy…' : '正在检查本地语音策略…')
    : !usable
      ? localSpeechPolicyMessage(policy, locale)
      : listening
        ? (en ? 'Stop dictation' : '停止语音输入')
        : (en ? 'Start local voice-to-text' : '开始本地语音转文字')
  const label = en ? 'Voice to text' : '语音转文字'

  return (
    <>
      <button
        type="button"
        className={`nomi-icon-btn nomi-voice-btn${listening ? ' is-listening' : ''}`}
        data-testid="agent-voice-input"
        data-voice-state={listening ? 'listening' : usable ? 'ready' : 'disabled'}
        aria-label={label}
        aria-pressed={listening}
        title={reason}
        disabled={!usable}
        onClick={() => void toggle()}
      >
        {listening ? <MicOff size={14} /> : <Mic size={14} />}
      </button>
      {(error || listening) && (
        <span
          className={`nomi-voice-status${error ? ' is-error' : ''}`}
          role={error ? 'alert' : 'status'}
          data-testid="agent-voice-status"
          title={error || interim || reason}
        >
          {error || interim || (en ? 'Listening…' : '正在听写…')}
        </span>
      )}
    </>
  )
}
