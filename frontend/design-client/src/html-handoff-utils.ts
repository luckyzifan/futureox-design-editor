import { zipSync, strToU8 } from 'fflate'
import { zipOffThread } from './zip-offload'
import { base64ToBytes } from './shared/encoding'
import type { exportDesignCode } from './automation/export'

export type DesignCodeResult = ReturnType<typeof exportDesignCode>

export const APPROXIMATE_HTML_NOTICE_ZH =
  'HTML/CSS 为可编辑语义布局近似交付（Flex/Grid），非像素级栅格导出；像素保真请使用 PNG/SVG/PDF 导出。'
export const APPROXIMATE_HTML_NOTICE_EN =
  'HTML/CSS is an editable approximate handoff (Flex/Grid), not a pixel-exact raster export; use PNG/SVG/PDF for pixel fidelity.'

/** Fixed visual height of the export dialog HTML preview; wide scenes scale
 * down to fit its width instead of opening on an empty or clipped slice. */
export const HTML_PREVIEW_VIEWPORT_HEIGHT = 220
/** Dialog card content width used before the host width is measured (jsdom,
 * first paint) so the preview scale stays deterministic without ResizeObserver. */
export const HTML_PREVIEW_FALLBACK_WIDTH = 562

/** Measure how a generated HTML scene sits inside the preview iframe slot:
 * the inner iframe keeps the authored scene width (so its document never
 * needs a horizontal scrollbar) and is scaled visually to the host width. */
export function fitHtmlPreview(sceneWidth: number, sceneHeight: number, containerWidth: number, viewportHeight = HTML_PREVIEW_VIEWPORT_HEIGHT) {
  const width = Number.isFinite(sceneWidth) && sceneWidth > 0 ? sceneWidth : 1
  const height = Number.isFinite(sceneHeight) && sceneHeight > 0 ? sceneHeight : 1
  const available = Number.isFinite(containerWidth) && containerWidth > 0 ? containerWidth : HTML_PREVIEW_FALLBACK_WIDTH
  const scale = Math.min(1, available / width)
  return {
    width,
    height,
    scale,
    frameWidth: width,
    frameHeight: Math.max(viewportHeight, viewportHeight / scale),
    viewportHeight,
  }
}

function codeExportFiles(result: DesignCodeResult): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {
    'index.html': strToU8(result.html),
    'styles.css': strToU8(result.css),
    'design-manifest.json': strToU8(
      JSON.stringify(
        {
          ...result,
          html: undefined,
          css: undefined,
          assets: result.assets.map(a => ({ ...a, dataUrl: undefined })),
        },
        null,
        2,
      ),
    ),
  }
  for (const asset of result.assets) {
    if (!asset.emitted || !asset.dataUrl) continue
    if (!/^assets\/[a-zA-Z0-9._-]+$/.test(asset.path)) throw new Error('Invalid asset output path')
    const base64 = asset.dataUrl.split(',')[1]
    if (!base64) throw new Error('Invalid embedded asset')
    files[asset.path] = base64ToBytes(base64)
  }
  return files
}

export function codeExportZip(result: DesignCodeResult): Uint8Array {
  return zipSync(codeExportFiles(result))
}

export function codeExportZipAsync(result: DesignCodeResult): Promise<Uint8Array> {
  return zipOffThread(codeExportFiles(result))
}

/** Inline shipped image assets into HTML/CSS for standalone preview and
 * clipboard snippets. The ZIP itself references portable `assets/...` paths. */
function inlineCodeAssets(result: DesignCodeResult, html: string, css: string): { html: string; css: string } {
  let nextHtml = html, nextCss = css
  for (const asset of result.assets) {
    if (
      asset.emitted &&
      asset.dataUrl &&
      /^data:image\/(png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/.test(asset.dataUrl) &&
      /^assets\/[A-Za-z0-9][A-Za-z0-9._-]*\.(png|jpg|webp|gif|avif)$/.test(asset.path)
    ) {
      nextCss = nextCss.split(asset.path).join(asset.dataUrl)
      nextHtml = nextHtml.split(asset.path).join(asset.dataUrl)
    }
  }
  return { html: nextHtml, css: nextCss }
}

export function sandboxedCodePreview(result: DesignCodeResult): string {
  const inlined = inlineCodeAssets(result, result.html, result.css)
  // Inline only our generated stylesheet; CSS '<' must never close the HTML style element.
  const css = inlined.css.replace(/</g, '\\3c ')
  const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'">`
  return inlined.html
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/gi, '')
    .replace('<link rel="stylesheet" href="styles.css">', () => `<style>${css}</style>`)
    .replace('<head>', () => `<head>${policy}`)
}

/** Extract a self-contained HTML + <style> snippet suitable for clipboard handoff or code inspection. */
export function formatHtmlCssSnippet(result: DesignCodeResult): string {
  const inlined = inlineCodeAssets(result, result.html, result.css)
  const match = /<main class="design-scene"[^>]*>([\s\S]*?)<\/main>/i.exec(inlined.html)
  const sceneBody = match ? match[1] : inlined.html
  const safeCss = inlined.css.trimEnd().replace(/<\/style/gi, '<\\/style')
  return [
    '<!-- Futureox Design approximate handoff HTML/CSS (Flex/Grid semantic layout, not pixel-exact raster export) -->',
    '<style>',
    safeCss,
    '</style>',
    `<main class="design-scene">\n${sceneBody}\n</main>`,
  ].join('\n')
}

export function sanitizeHtmlZipName(base: string): string {
  const cleaned = base
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return `${cleaned || 'design'}-html.zip`
}
