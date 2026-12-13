import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { webPath } from './web-path'
import './document-opening.css'

export type OpeningCanvasTarget = { document: object; pageId: string; epoch: number }
export type DocumentOpeningStage = 'canvas' | 'ready' | 'failed'
type OpeningKind = 'import' | 'open'
type Opening = { token: number; kind: OpeningKind } & (
  | { phase: 'reading' | 'ready' }
  | { phase: 'canvas'; target: OpeningCanvasTarget | 'source' }
)

const EXIT_MS = 180

export function useDocumentOpening() {
  const serial = useRef(0)
  const [activity, setActivity] = useState<Opening | null>(null)
  const begin = useCallback((kind: OpeningKind) => {
    const token = ++serial.current
    setActivity({ token, kind, phase: 'reading' })
    return token
  }, [])
  const canvas = useCallback((token: number, target: OpeningCanvasTarget | 'source') => {
    setActivity(current => current?.token === token && current.phase === 'reading'
      ? { ...current, phase: 'canvas', target } : current)
  }, [])
  const settle = useCallback((token: number, status: 'ready' | 'failed') => {
    setActivity(current => {
      if (current?.token !== token || current.phase === 'ready') return current
      if (status === 'failed') return null
      if (current.phase !== 'canvas') return current
      return { token, kind: current.kind, phase: 'ready' }
    })
  }, [])
  const cancelReading = useCallback((token: number) => {
    setActivity(current => current?.token === token && current.phase === 'reading' ? null : current)
  }, [])
  useEffect(() => {
    if (activity?.phase !== 'ready') return
    const timer = setTimeout(() => {
      setActivity(current => current === activity ? null : current)
    }, EXIT_MS)
    return () => clearTimeout(timer)
  }, [activity])
  return { activity, begin, canvas, settle, cancelReading }
}

export function openingMatches(target: OpeningCanvasTarget, current: OpeningCanvasTarget) {
  return target.document === current.document && target.pageId === current.pageId && target.epoch === current.epoch
}

/** Keep inner canvas loading placeholders suppressed through the entire mounted
 * lifetime of the global overlay, including its ready-phase exit fade. */
export function documentOpeningSuppressesCanvasLoading(activity: Opening | null): boolean {
  return activity !== null
}

export function DocumentOpening({ activity, english, onCancel }: { activity: Opening | null; english: boolean; onCancel?: () => void }) {
  const cancelRef = useRef(onCancel)
  cancelRef.current = onCancel
  const canCancel = !!activity && activity.phase !== 'ready' && !!onCancel
  useEffect(() => {
    if (!canCancel) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      cancelRef.current?.()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [canCancel])
  if (!activity) return null
  const label = activity.phase === 'reading'
    ? activity.kind === 'import'
      ? (english ? 'Importing design' : '正在导入设计')
      : (english ? 'Opening design' : '正在打开设计')
    : activity.phase === 'canvas'
      ? (english ? 'Preparing canvas' : '正在准备画布')
      : (english ? 'Canvas ready' : '画布已就绪')
  const milestones = activity.phase === 'reading' ? 0 : activity.phase === 'canvas' ? 1 : 2
  const style = {
    '--document-opening-fill': milestones / 2,
    '--document-opening-exit': `${EXIT_MS}ms`,
  } as CSSProperties
  return <div className="document-opening" data-testid="document-opening" data-phase={activity.phase} style={style}>
    <div className="document-opening-card">
      <span className="document-opening-mark" aria-hidden="true">
        <img src={webPath('/branding/futureox-desgin.svg')} width="32" height="32" alt="" />
      </span>
      <span className="document-opening-label" role="status">{label}</span>
      <div className="document-opening-track" role="progressbar" aria-label={english ? 'Open design' : '设计打开进度'}
        aria-valuemin={0} aria-valuemax={2} aria-valuenow={milestones} aria-valuetext={label}>
        <span className="document-opening-fill" aria-hidden="true" />
        {milestones < 2 && <span className="document-opening-pulse" aria-hidden="true" />}
      </div>
      {canCancel && <button type="button" className="document-opening-cancel" data-desktop-dialog="" onClick={onCancel}>
        {english ? 'Cancel' : '取消'}
      </button>}
    </div>
  </div>
}
