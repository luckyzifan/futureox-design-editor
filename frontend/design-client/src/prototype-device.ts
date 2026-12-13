export type DeviceFramePresetId = 'none' | 'auto' | 'iphone-16-pro' | 'ipad-pro-11' | 'macbook-pro-14' | 'desktop-1440'

export type DeviceFramePreset = {
  id: Exclude<DeviceFramePresetId, 'auto'>
  zh: string
  en: string
  category: 'none' | 'phone' | 'tablet' | 'laptop' | 'desktop'
  width: number
  height: number
  bezelPx: number
  outerRadius: number
  screenRadius: number
  notch: 'island' | 'camera' | 'browser' | 'none'
  hasChin?: boolean
}

export const DEVICE_FRAME_PRESETS: readonly DeviceFramePreset[] = [
  { id: 'none', zh: '无设备外框', en: 'No device frame', category: 'none', width: 0, height: 0, bezelPx: 0, outerRadius: 0, screenRadius: 0, notch: 'none' },
  { id: 'iphone-16-pro', zh: 'iPhone 16 Pro', en: 'iPhone 16 Pro', category: 'phone', width: 393, height: 852, bezelPx: 14, outerRadius: 46, screenRadius: 34, notch: 'island' },
  { id: 'ipad-pro-11', zh: 'iPad Pro 11"', en: 'iPad Pro 11"', category: 'tablet', width: 834, height: 1194, bezelPx: 18, outerRadius: 30, screenRadius: 16, notch: 'camera' },
  { id: 'macbook-pro-14', zh: 'MacBook Pro 14"', en: 'MacBook Pro 14"', category: 'laptop', width: 1512, height: 982, bezelPx: 14, outerRadius: 16, screenRadius: 6, notch: 'camera', hasChin: true },
  { id: 'desktop-1440', zh: '桌面浏览器', en: 'Desktop 1440', category: 'desktop', width: 1440, height: 900, bezelPx: 8, outerRadius: 12, screenRadius: 4, notch: 'browser' },
]

export const PRESENTATION_BACKDROPS = [
  { id: 'default', color: '', zh: '默认背景', en: 'Default background' },
  { id: 'dark', color: '#141519', zh: '深色', en: 'Dark' },
  { id: 'slate', color: '#262933', zh: '石墨灰', en: 'Slate' },
  { id: 'light', color: '#eceef2', zh: '浅灰', en: 'Light' },
  { id: 'white', color: '#ffffff', zh: '白色', en: 'White' },
] as const

export type PresentationBackdropId = typeof PRESENTATION_BACKDROPS[number]['id']

export function resolveDeviceFrame(presetId: DeviceFramePresetId, frameWidth: number, frameHeight: number): DeviceFramePreset {
  if (presetId !== 'auto') return DEVICE_FRAME_PRESETS.find(preset => preset.id === presetId) ?? DEVICE_FRAME_PRESETS[0]
  // Auto device frames are orientation-independent: a landscape 852×393 phone
  // and a landscape 1194×834 iPad must match their portrait presets.
  const short = Math.min(frameWidth, frameHeight), long = Math.max(frameWidth, frameHeight)
  if (short <= 480 && long >= 560) return DEVICE_FRAME_PRESETS.find(preset => preset.id === 'iphone-16-pro')!
  if (short <= 1024 && long >= 700 && long <= 1300) return DEVICE_FRAME_PRESETS.find(preset => preset.id === 'ipad-pro-11')!
  if (frameWidth >= 1100) return DEVICE_FRAME_PRESETS.find(preset => preset.id === 'macbook-pro-14')!
  return DEVICE_FRAME_PRESETS[0]
}
