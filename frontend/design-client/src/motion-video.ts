import { useEffect, useState } from 'react'
import { desktopBridge } from './desktop'
export {
  defaultMotionFps,
  encodeDesktopFrames,
  maxPresetMotionFps,
  motionClipExportDurationMs,
  motionClipExportPlan,
  motionFileName,
  motionPreviewTimes,
  resolveMotionFpsForClip,
  MOTION_EXPORT_DEFAULT_FPS,
  MOTION_PREVIEW_FPS,
  MOTION_PREVIEW_HEIGHT,
  MOTION_PREVIEW_MAX_FRAMES,
  MOTION_PREVIEW_MAX_MS,
  MOTION_PREVIEW_WIDTH,
  MOTION_VIDEO_FPS_OPTIONS,
} from './motion-preview.ts'

export type VideoEncodeAvailability = 'unsupported' | 'checking' | 'available' | 'unavailable'

export function useVideoEncodeStatus(): VideoEncodeAvailability {
  const [status, setStatus] = useState<VideoEncodeAvailability>(() =>
    desktopBridge()?.videoEncode ? 'checking' : 'unsupported',
  )
  useEffect(() => {
    const bridge = desktopBridge()?.videoEncode
    if (!bridge) {
      setStatus('unsupported')
      return undefined
    }
    setStatus('checking')
    let cancelled = false
    void bridge.status().then(
      result => {
        if (!cancelled) setStatus(result.status === 'ok' && result.available ? 'available' : 'unavailable')
      },
      () => {
        if (!cancelled) setStatus('unavailable')
      },
    )
    return () => {
      cancelled = true
    }
  }, [])
  return status
}

export function useVideoEncodeAvailable(): boolean {
  return useVideoEncodeStatus() === 'available'
}
