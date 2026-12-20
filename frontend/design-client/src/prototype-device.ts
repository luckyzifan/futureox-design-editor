export type DeviceFramePresetId =
  | 'none'
  | 'auto'
  | 'iphone-16'
  | 'iphone-16-pro'
  | 'iphone-16-pro-max'
  | 'iphone-se'
  | 'pixel-9'
  | 'galaxy-s25'
  | 'ipad-pro-11'
  | 'ipad-pro-13'
  | 'apple-watch-ultra'
  | 'macbook-pro-14'
  | 'macbook-pro-16'
  | 'desktop-1440'
  | 'desktop-1920'

export type DeviceOrientation = 'portrait' | 'landscape'

export type DeviceShellColorId = 'obsidian' | 'titanium' | 'silver' | 'midnight' | 'starlight'

export type DeviceShellColor = {
  id: DeviceShellColorId
  zh: string
  en: string
  bezelBg: string
  borderColor: string
}

export const DEVICE_SHELL_COLORS: readonly DeviceShellColor[] = [
  { id: 'obsidian', zh: '深空黑', en: 'Obsidian', bezelBg: '#16171b', borderColor: '#2c2f36' },
  { id: 'titanium', zh: '原色钛金属', en: 'Natural Titanium', bezelBg: '#7a756e', borderColor: '#a39e95' },
  { id: 'silver', zh: '银色', en: 'Silver', bezelBg: '#d8dce2', borderColor: '#b8bec8' },
  { id: 'midnight', zh: '午夜色', en: 'Midnight', bezelBg: '#1c2433', borderColor: '#303d55' },
  { id: 'starlight', zh: '星光色', en: 'Starlight', bezelBg: '#ece6db', borderColor: '#cfc7b9' },
] as const

export type DeviceFramePreset = {
  id: Exclude<DeviceFramePresetId, 'auto'>
  zh: string
  en: string
  category: 'none' | 'phone' | 'tablet' | 'watch' | 'laptop' | 'desktop'
  width: number
  height: number
  bezelPx: number
  outerRadius: number
  screenRadius: number
  notch: 'island' | 'camera' | 'browser' | 'none'
  hasChin?: boolean
  supportsOrientation?: boolean
}

export const DEVICE_FRAME_PRESETS: readonly DeviceFramePreset[] = [
  { id: 'none', zh: '无设备外框', en: 'No device frame', category: 'none', width: 0, height: 0, bezelPx: 0, outerRadius: 0, screenRadius: 0, notch: 'none' },
  { id: 'iphone-16', zh: 'iPhone 16', en: 'iPhone 16', category: 'phone', width: 393, height: 852, bezelPx: 14, outerRadius: 46, screenRadius: 34, notch: 'island', supportsOrientation: true },
  { id: 'iphone-16-pro', zh: 'iPhone 16 Pro', en: 'iPhone 16 Pro', category: 'phone', width: 393, height: 852, bezelPx: 14, outerRadius: 46, screenRadius: 34, notch: 'island', supportsOrientation: true },
  { id: 'iphone-16-pro-max', zh: 'iPhone 16 Pro Max', en: 'iPhone 16 Pro Max', category: 'phone', width: 440, height: 956, bezelPx: 14, outerRadius: 50, screenRadius: 38, notch: 'island', supportsOrientation: true },
  { id: 'iphone-se', zh: 'iPhone SE', en: 'iPhone SE', category: 'phone', width: 375, height: 667, bezelPx: 18, outerRadius: 36, screenRadius: 6, notch: 'camera', hasChin: true, supportsOrientation: true },
  { id: 'pixel-9', zh: 'Pixel 9', en: 'Pixel 9', category: 'phone', width: 412, height: 915, bezelPx: 12, outerRadius: 40, screenRadius: 28, notch: 'camera', supportsOrientation: true },
  { id: 'galaxy-s25', zh: 'Galaxy S25', en: 'Galaxy S25', category: 'phone', width: 412, height: 915, bezelPx: 10, outerRadius: 34, screenRadius: 24, notch: 'camera', supportsOrientation: true },
  { id: 'ipad-pro-11', zh: 'iPad Pro 11"', en: 'iPad Pro 11"', category: 'tablet', width: 834, height: 1194, bezelPx: 18, outerRadius: 30, screenRadius: 16, notch: 'camera', supportsOrientation: true },
  { id: 'ipad-pro-13', zh: 'iPad Pro 13"', en: 'iPad Pro 13"', category: 'tablet', width: 1032, height: 1376, bezelPx: 18, outerRadius: 32, screenRadius: 18, notch: 'camera', supportsOrientation: true },
  { id: 'apple-watch-ultra', zh: 'Apple Watch Ultra', en: 'Apple Watch Ultra', category: 'watch', width: 410, height: 502, bezelPx: 20, outerRadius: 72, screenRadius: 54, notch: 'none', supportsOrientation: false },
  { id: 'macbook-pro-14', zh: 'MacBook Pro 14"', en: 'MacBook Pro 14"', category: 'laptop', width: 1512, height: 982, bezelPx: 14, outerRadius: 16, screenRadius: 6, notch: 'camera', hasChin: true, supportsOrientation: false },
  { id: 'macbook-pro-16', zh: 'MacBook Pro 16"', en: 'MacBook Pro 16"', category: 'laptop', width: 1728, height: 1117, bezelPx: 14, outerRadius: 18, screenRadius: 6, notch: 'camera', hasChin: true, supportsOrientation: false },
  { id: 'desktop-1440', zh: '桌面浏览器 1440', en: 'Desktop 1440', category: 'desktop', width: 1440, height: 900, bezelPx: 8, outerRadius: 12, screenRadius: 4, notch: 'browser', supportsOrientation: false },
  { id: 'desktop-1920', zh: '桌面浏览器 1920', en: 'Desktop 1920', category: 'desktop', width: 1920, height: 1080, bezelPx: 8, outerRadius: 12, screenRadius: 4, notch: 'browser', supportsOrientation: false },
]

export const DEVICE_FRAME_PRESET_IDS: readonly DeviceFramePresetId[] = [
  'none',
  'auto',
  ...DEVICE_FRAME_PRESETS.filter((p) => p.id !== 'none').map((p) => p.id),
]

export function isDeviceFramePresetId(value: unknown): value is DeviceFramePresetId {
  return typeof value === 'string' && (DEVICE_FRAME_PRESET_IDS as readonly string[]).includes(value)
}

export function orientDeviceFrame(
  preset: DeviceFramePreset,
  orientation: DeviceOrientation = 'portrait',
): DeviceFramePreset {
  if (preset.id === 'none' || !preset.supportsOrientation) return preset
  const isNaturallyPortrait = preset.height >= preset.width
  const wantsPortrait = orientation === 'portrait'
  if (isNaturallyPortrait === wantsPortrait) return preset
  return { ...preset, width: preset.height, height: preset.width }
}

export const PRESENTATION_BACKDROPS = [
  { id: 'default', color: '', zh: '默认背景', en: 'Default background' },
  { id: 'dark', color: '#141519', zh: '深色', en: 'Dark' },
  { id: 'slate', color: '#262933', zh: '石墨灰', en: 'Slate' },
  { id: 'light', color: '#eceef2', zh: '浅灰', en: 'Light' },
  { id: 'white', color: '#ffffff', zh: '白色', en: 'White' },
] as const

export type PresentationBackdropId = typeof PRESENTATION_BACKDROPS[number]['id']

export function resolveDeviceFrame(
  presetId: DeviceFramePresetId,
  frameWidth: number,
  frameHeight: number,
  orientation?: DeviceOrientation,
): DeviceFramePreset {
  if (presetId !== 'auto') {
    const found = DEVICE_FRAME_PRESETS.find((preset) => preset.id === presetId) ?? DEVICE_FRAME_PRESETS[0]
    return orientation ? orientDeviceFrame(found, orientation) : found
  }
  // Auto device frames are orientation-independent: a landscape 852×393 phone
  // and a landscape 1194×834 iPad match their hardware presets cleanly.
  const short = Math.min(frameWidth, frameHeight)
  const long = Math.max(frameWidth, frameHeight)
  let matched = DEVICE_FRAME_PRESETS[0]
  if (short <= 420 && long >= 360 && long <= 540) {
    matched = DEVICE_FRAME_PRESETS.find((preset) => preset.id === 'apple-watch-ultra')!
  } else if (short <= 480 && long >= 560) {
    matched = DEVICE_FRAME_PRESETS.find((preset) => preset.id === 'iphone-16-pro')!
  } else if (short <= 1024 && long >= 700 && long <= 1300) {
    matched = DEVICE_FRAME_PRESETS.find((preset) => preset.id === 'ipad-pro-11')!
  } else if (short >= 950 && short <= 1100 && long > 1300 && long <= 1450) {
    matched = DEVICE_FRAME_PRESETS.find((preset) => preset.id === 'ipad-pro-13')!
  } else if (frameWidth >= 1800) {
    matched = DEVICE_FRAME_PRESETS.find((preset) => preset.id === 'desktop-1920')!
  } else if (frameWidth >= 1100) {
    matched = DEVICE_FRAME_PRESETS.find((preset) => preset.id === 'macbook-pro-14')!
  }
  return orientation ? orientDeviceFrame(matched, orientation) : matched
}
