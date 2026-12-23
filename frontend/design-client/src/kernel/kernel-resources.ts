import { kernelAssetPath } from './initialization'
let bundledFontPromise: Promise<Uint8Array> | undefined
let injectedFont: Uint8Array | undefined

/** Keep the exact bundled font contract, but overlap its transfer with WASM
 * compilation. A failure of either dependency rejects the authoritative boot. */
export async function loadKernelResourcePair(initialize: () => Promise<unknown>, loadFont: () => Promise<Uint8Array>) {
  const [, font] = await Promise.all([initialize(), loadFont()])
  return font
}

/** Explicit test/desktop resource injection supplies the already-read default
 * font, so isolated preview engines can load it without a relative fetch. */
export function rememberInjectedKernelFont(font: Uint8Array | undefined) {
  injectedFont = font
}

export function injectedKernelFont(): Uint8Array | undefined {
  return injectedFont
}

/** Drop the shared preview font after host memory pressure. */
export function clearBundledKernelFontCache() {
  bundledFontPromise = undefined
}

/** Load the bundled default face for engines that bypass the layout/render
 * workers (pixel diff and Home fallback). One promise is shared by concurrent
 * previews; callers never mutate the returned bytes. */
export function loadBundledKernelFont(fetchFont: typeof fetch = fetch): Promise<Uint8Array> {
  if (injectedFont) return Promise.resolve(injectedFont)
  if (!bundledFontPromise) {
    const request = (async () => {
      const response = await fetchFont(kernelAssetPath('/fonts/NotoSansSC.ttf'))
      if (!response.ok) throw Error('无法载入矢量字形字体')
      return new Uint8Array(await response.arrayBuffer())
    })()
    bundledFontPromise = request
    request.catch(() => { if (bundledFontPromise === request) bundledFontPromise = undefined })
  }
  return bundledFontPromise
}

export async function loadKernelResources(initialize: () => Promise<unknown>, fetchFont: typeof fetch = fetch) {
  return loadKernelResourcePair(initialize, async () => {
    const response = await fetchFont(kernelAssetPath('/fonts/NotoSansSC.ttf'))
    if (!response.ok) throw Error('无法载入矢量字形字体')
    return new Uint8Array(await response.arrayBuffer())
  })
}
